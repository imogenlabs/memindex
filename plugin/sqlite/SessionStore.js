var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var Dr=Object.create;var qe=Object.defineProperty;var Cr=Object.getOwnPropertyDescriptor;var yr=Object.getOwnPropertyNames;var Lr=Object.getPrototypeOf,Mr=Object.prototype.hasOwnProperty;var vr=(n,e)=>{for(var t in e)qe(n,t,{get:e[t],enumerable:!0})},gs=(n,e,t,s)=>{if(e&&typeof e=="object"||typeof e=="function")for(let r of yr(e))!Mr.call(n,r)&&r!==t&&qe(n,r,{get:()=>e[r],enumerable:!(s=Cr(e,r))||s.enumerable});return n};var ht=(n,e,t)=>(t=n!=null?Dr(Lr(n)):{},gs(e||!n||!n.__esModule?qe(t,"default",{value:n,enumerable:!0}):t,n)),wr=n=>gs(qe({},"__esModule",{value:!0}),n);var Pi={};vr(Pi,{SessionStore:()=>ms,rollupObservationFileLists:()=>Ar});module.exports=wr(Pi);var Ur=new Set;function re(n,e,t="additive",s){for(let r of Ur)r({scope:n,reason:e,kind:t,...s?{changes:s}:{}})}var ps=require("bun:sqlite"),Ye=require("crypto"),Nt=ht(require("path"),1);var Fe=require("bun:sqlite"),D=require("fs"),P=require("path"),ut=require("crypto"),jt=require("url");var M=require("path"),ys=require("os"),Ze=require("fs"),Ls=require("url");var Ss=require("os"),Ns=require("path");function G(n,e=process.platform,t=(0,Ss.homedir)()){return typeof n!="string"||n.length===0?n:n==="~"?t:n.startsWith("~/")||e==="win32"&&n.startsWith("~\\")?(0,Ns.join)(t,n.slice(2)):n}var Ds=require("fs"),Cs=require("os"),bt=require("path");var y=require("fs"),Is=require("crypto"),X=require("path");var Pr=null;function xr(n){return(Pr??process.stderr.write.bind(process.stderr))(n)}function _e(n){xr(n)}var Fi=Promise.resolve();var Rs=process.platform==="win32",kr=new Set(["EPERM","EBUSY","EACCES"]),hs=[10,20,40,80,160,320];function Xr(n,e,t=y.renameSync,s=Rs){for(let r=0;;r++)try{t(n,e);return}catch(o){if(!s||r>=hs.length||!kr.has(o.code??""))throw o;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,hs[r])}}function Oe(n){return n.replace(/^\uFEFF/,"")}function It(n){return JSON.parse(Oe(n))}function pe(n){return It((0,y.readFileSync)(n,"utf-8"))}function Fr(n){(0,y.existsSync)(n)||(0,y.mkdirSync)(n,{recursive:!0})}function bs(n){try{return(0,y.realpathSync)(n)}catch(e){if(e.code!=="ENOENT")throw e;let t=(0,X.dirname)(n);return t===n?n:(0,X.join)(bs(t),(0,X.basename)(n))}}function $r(n){let e=n,t=new Set;try{for(;(0,y.lstatSync)(e).isSymbolicLink();){let s=(0,X.resolve)(e);if(t.has(s))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});t.add(s);try{return(0,y.realpathSync)(e)}catch(r){if(r.code!=="ENOENT")throw r;let o=r instanceof Error?r:new Error(String(r));_e(`memindex: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,y.readlinkSync)(e);e=(0,X.resolve)(bs((0,X.dirname)((0,X.resolve)(e))),i)}}}catch(s){if(s.code!=="ENOENT")throw s}return e}function B(n,e,t={}){Br(n,JSON.stringify(e,null,2)+`
`,t)}function Br(n,e,t={}){let s=$r(n);Fr((0,X.dirname)(s));let r=(0,X.dirname)(s),o=(0,X.basename)(s),i=(0,X.join)(r,`.${o}.${process.pid}.${(0,Is.randomBytes)(6).toString("hex")}.tmp`),a=Buffer.from(e,"utf-8"),d=t.mode;if(d===void 0)try{d=(0,y.statSync)(s).mode&511}catch{}let c;try{c=d!==void 0?(0,y.openSync)(i,"wx",d):(0,y.openSync)(i,"wx");let l=0;for(;l<a.length;){let u=(0,y.writeSync)(c,a,l,a.length-l);if(u===0)throw new Error(`writeSync stalled at ${l}/${a.length} bytes`);l+=u}if((0,y.fsyncSync)(c),(0,y.closeSync)(c),c=void 0,Xr(i,s),!Rs){let u;try{u=(0,y.openSync)(r,"r"),(0,y.fsyncSync)(u)}catch(E){let p=E instanceof Error?E:new Error(String(E));_e(`memindex: directory fsync failed for ${r}: ${p.message}
`)}finally{if(u!==void 0)try{(0,y.closeSync)(u)}catch{}}}}catch(l){if(c!==void 0)try{(0,y.closeSync)(c)}catch{}try{(0,y.unlinkSync)(i)}catch{}throw l}}var ze="MEMINDEX_",Hr="AGENT_MEM_",Je=[Hr];function Rt(n){return n.startsWith(ze)||Je.some(e=>n.startsWith(e))}function jr(n=process.env){for(let e of Je)for(let t of Object.keys(n)){if(!t.startsWith(e))continue;let s=ze+t.slice(e.length);n[s]===void 0&&(n[s]=n[t])}}function Qe(n){let e=null;for(let t of Je)for(let s of Object.keys(n)){if(!s.startsWith(t))continue;let r=ze+s.slice(t.length);(e??n)[r]===void 0&&(e??={...n},e[r]=n[s])}return e??n}jr();var Wr=n=>n!==null&&typeof n=="object"&&!Array.isArray(n);function Os(n){let e=n.env;return Wr(e)&&Object.keys(e).some(Rt)?"nested":"flat"}function me(n){return Os(n)==="nested"?n.env:n}function As(n){return Os(n)!=="nested"?n:Object.fromEntries(Object.entries(n).filter(([e])=>!Rt(e)))}function Ae(n=process.env,e=(0,Cs.homedir)()){if(n.MEMINDEX_DATA_DIR)return G(n.MEMINDEX_DATA_DIR,process.platform,e);let t=(0,bt.join)(e,".memindex"),s=(0,bt.join)(t,"settings.json");try{if((0,Ds.existsSync)(s)){let r=pe(s);if(r===null||typeof r!="object"||Array.isArray(r))return t;let o=Qe(me(r));if(typeof o.MEMINDEX_DATA_DIR=="string"&&o.MEMINDEX_DATA_DIR)return G(o.MEMINDEX_DATA_DIR,process.platform,e)}}catch{}return t}function Gr(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,M.dirname)((0,Ls.fileURLToPath)(__IMPORT_META_URL__))}var ta=Gr();function Kr(n){let e=process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;if(e&&n===e)throw new Error(`A test resolved the real data folder ${n}. Point MEMINDEX_DATA_DIR at a temporary directory (and pass env: process.env to any child process the test starts).`);return n}function De(){return Kr(Ae())}var v=De(),Yr=(0,M.join)((0,ys.homedir)(),".claude"),Vr=process.env.CLAUDE_CONFIG_DIR||Yr,sa=(0,M.join)(Vr,"plugins","marketplaces","memindex");var qr=(0,M.join)(v,"logs"),ae=(0,M.join)(v,"settings.json"),fe="memindex.db";var et=(0,M.join)(v,fe),Ms=(0,M.join)(v,"observer-sessions"),Ce=(0,M.basename)(Ms);function tt(n){if((0,Ze.mkdirSync)(n,{recursive:!0,mode:448}),process.platform!=="win32")try{(0,Ze.chmodSync)(n,448)}catch{}}var J={dataDir:()=>v,workerPid:()=>(0,M.join)(v,"worker.pid"),workerHeartbeat:()=>(0,M.join)(v,"worker-heartbeat.json"),serverPid:()=>(0,M.join)(v,".server-beta.pid"),serverPort:()=>(0,M.join)(v,".server-beta.port"),serverRuntime:()=>(0,M.join)(v,".server-beta.runtime.json"),settings:()=>(0,M.join)(v,"settings.json"),database:()=>(0,M.join)(v,fe),chroma:()=>(0,M.join)(v,"chroma"),combinedCerts:()=>(0,M.join)(v,"combined_certs.pem"),transcriptsConfig:()=>(0,M.join)(v,"transcript-watch.json"),transcriptsState:()=>(0,M.join)(v,"transcript-watch-state.json"),corpora:()=>(0,M.join)(v,"corpora"),supervisorRegistry:()=>(0,M.join)(v,"supervisor.json"),envFile:()=>(0,M.join)(v,".env"),logsDir:()=>qr};var Js=require("util"),ee=require("fs"),W=require("path"),Pe=require("os");var st={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,WINDOWS_MULTIPLIER:1.5};function zr(n=process.platform){return n==="win32"?8e3:5e3}function vs(n=process.platform){return st.SESSION_INIT_HOOK_CAP-zr(n)}function ws(n){return process.platform==="win32"?Math.round(n*st.WINDOWS_MULTIPLIER):n}var U=require("fs"),$s=require("path");var we=require("fs");var Me=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,de=`(?=${Me}{8})${Me}*[A-Za-z]${Me}*`;function Ot(n){return new RegExp(`${n}${de}`,"gi")}function Jr(n){let e=String.raw`(?:(?<=\\[nrt])|\b)`,t=n.regex.source.replace(/(^|\||\(\?:|\(\?<=)\\b/g,`$1${e}`);return{...n,regex:new RegExp(t,n.regex.flags)}}var ge=String.raw`\s{0,8}`,ve=String.raw`\\{0,3}["']?`;function Le(n){return`(?<=${n}${ve}${ge}[=:]${ge}${ve})`}var nt=String.raw`(?:token|secret|api_key)`,rt=String.raw`\\{0,3}["']`,At=String.raw`(?<!\\)"`,Qr=String.raw`(?:^|[\s?&]|\\[nrt]|${At})`,Zr=String.raw`(?:^|\n|\\n|${At})[ \t]{0,8}(?:-[ \t]{1,8})?`,eo=String.raw`(?:${rt})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${At})`,to=new RegExp([`${Le(String.raw`\b\w*_${nt}`)}${de}`,`(?<=${rt}${nt}${rt}${ge}:${ge}${rt})${de}`,`(?<=${Qr}${nt}=${ve})${de}(?!\\(|${Me})`,String.raw`(?<=--(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${ve})${de}`,`(?<=${Zr}${nt}:[ \\t]{1,8}${ve})${de}(?=${eo})`].join("|"),"gi"),Us=[{name:"url_password",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'\"<>]*:)(?!(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^\s<>@]+>)@)[^\s\/@'\"<>]+(?=@)/gi},{name:"cookie",regex:/(?<=(?:^|[\r\n])[ \t]*(?:[<>][ \t]*)?(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^\r\n<]{4,}|(?<='(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^'\r\n<]{4,}|(?<="(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?:\\.|[^"\\\r\n<]){4,}|(?<=\b(?:set-)?cookie\\{0,2}["']?\s*:\s*\\{0,2}["']?)(?![ \t])[^\\\r\n"'`<]{4,}/gi},{name:"aws_access_key",regex:/AKIA[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${Le(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}`,"gi")},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,endMarker:/-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g},{name:"stripe_key",regex:/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g},{name:"google_api_key",regex:/\bAIza[0-9A-Za-z_-]{35}(?!\w)/g},{name:"google_oauth_secret",regex:/\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?![\w-])/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{24,}|hvb\.[\w-]{138,})(?![\w-])/g},{name:"supabase_token",regex:/\bsbp_[a-f0-9]{40}(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+/]{20,}={0,2}_[A-Za-z0-9+/]{43}(?![\w+/]))/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"nvidia_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?![\w-])/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{32,}(?!\w)/g},{name:"gitlab_token",regex:/\bgl(?:pat|ptt|rt|dt|cbt|ft|imt|agent|oas|soat)-[A-Za-z0-9_-]{20,}(?![\w-])/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{34,}(?!\w)/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}(?!\w)/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{40,}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9]{40,}(?![\w-])/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"heroku_token",regex:/\bHRKU-AA[A-Za-z0-9_-]{58}(?![\w-])/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+/]{32,400}={0,2}(?![\w+/=]))/g},{name:"postman_token",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"doppler_token",regex:/\bdp\.(?:pt|st|ct)\.[A-Za-z0-9_-]{43,}(?![\w-])/g},{name:"slack_webhook",regex:/https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9\/_-]{20,}/g},{name:"discord_webhook",regex:/https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,}\/[A-Za-z0-9_-]{40,}/g},{name:"stripe_webhook_secret",regex:/\bwhsec_[A-Za-z0-9]{24,}(?!\w)/g},{name:"pypi_token",regex:/\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}(?![\w-])/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}(?!\w)/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}(?!\w)/g},{name:"docker_hub_token",regex:/\bdckr_pat_[A-Za-z0-9_-]{20,}(?![\w-])/g},{name:"aws_temp_access_key",regex:/\bASIA[0-9A-Z]{16}\b/g},{name:"aws_session_token",regex:new RegExp(`${Le(String.raw`\b(?:aws_(?:session|security)_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}`,"gi")},{name:"memindex_worker_secret",regex:/(?<=\bworker-secret=|\bX-Memindex-Secret\s*:\s*)[a-f0-9]{64}(?![a-f0-9])/gi},{name:"memindex_key",regex:new RegExp("\\bmi_[A-Za-z0-9_-]{32,}","g")},{name:"generic_password",regex:Ot(Le(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:to},{name:"bearer_token",regex:Ot(String.raw`(?<=\bAuthorization\s*:\s*Bearer\s*)`)},{name:"basic_auth",regex:new RegExp(String.raw`(?<=\bAuthorization\s*:\s*Basic\s+)[A-Za-z0-9+/_-]{8,}={0,2}`,"gi")},{name:"cli_flag_secret",regex:new RegExp(String.raw`(?<=(?:^|\s)--(?:auth[-_]?token|access[-_]?token|api[-_]?key|client[-_]?secret|token|password|passwd|secret)(?:=|\s+)["']?)[^\s"'<>$%]{8,}`,"gi")},{name:"bare_secret",regex:Ot(Le(String.raw`\b(?:api-key|apikey)`))}].map(Jr),so=1024*1024,no="<redacted type='oversize'/>";function ro(n,e){let t=0;e.lastIndex=0;for(let s of n.matchAll(e))t=s.index+s[0].length;return t}function it(n,e){if(!e.enabled||n.length===0)return{redacted:n,counts:{},oversize:!1};if(n.length>so)return _.warn("REDACT","field exceeds the 1M-char redaction cap; replaced by an oversize marker",void 0,{inputLength:n.length}),{redacted:no,counts:{oversize:1},oversize:!0};let t=new Set(e.disabledBuiltinPatterns??[]),s={},r=n;if(!t.has("cookie")&&/cookie/i.test(n)){let a=!1;try{JSON.parse(n),a=!0}catch{}if(a){let d="<redacted type='cookie'/>",c=Us.find(p=>p.name==="cookie").regex,l=()=>(s.cookie=(s.cookie??0)+1,d),u=[],E=!1;r=n.replace(/"(?:\\.|[^"\\])*"|[{}\[\],]/g,(p,m)=>{if(p==="{"||p==="[")return u.push(p==="["&&(E||u.at(-1)===!0)),E=!1,p;if((p==="}"||p==="]")&&u.pop(),p===","||p==="}"||p==="]")return E=!1,p;let g=JSON.parse(p);if(/^\s*:/.test(n.slice(m+p.length)))return E=/^(?:set-)?cookie$/i.test(g),p;let L=E||u.at(-1)===!0;if(E=!1,L&&g.length>=4)return g===d?p:'"'+l()+'"';c.lastIndex=0;let O=[...g.matchAll(c)];if(O.length===0)return p;let T=[];for(let f=1;f<p.length-1;)T.push(f),f+=p[f]==="\\"?p[f+1]==="u"?6:2:1;T.push(p.length-1);let S=p;for(let f of O.reverse()){let N=T[f.index],I=T[f.index+f[0].length];S=S.slice(0,N)+l()+S.slice(I)}return S})}}let o=[];for(let a of e.customPatterns??[]){if(!a.name||a.name.length===0){_.warn("REDACT","custom pattern skipped: missing name",void 0,{pattern:a});continue}try{o.push({name:a.name,regex:new RegExp(a.regex,"g")})}catch(d){_.warn("REDACT","custom pattern skipped: invalid regex",{name:a.name},d instanceof Error?d:new Error(String(d)))}}let i=[...o,...Us];for(let a of i){if(t.has(a.name))continue;let d=a.endMarker?ro(r,a.endMarker):r.length;d!==0&&(a.regex.lastIndex=0,r=r.slice(0,d).replace(a.regex,c=>a.name==="generic_token"&&/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(c)?c:(s[a.name]=(s[a.name]??0)+1,`<redacted type='${a.name}'/>`))+r.slice(d))}return e.logMatches&&Object.keys(s).length>0&&_.debug("REDACT","patterns matched",void 0,{counts:s}),{redacted:r,counts:s,oversize:!1}}function oo(n){if(!n||n.trim()==="")return[];try{let e=JSON.parse(n);return Array.isArray(e)?e.filter(t=>t&&typeof t.name=="string"&&typeof t.regex=="string"):(_.warn("REDACT","MEMINDEX_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}catch(e){return _.warn("REDACT","failed to parse MEMINDEX_REDACT_CUSTOM_PATTERNS as JSON",void 0,e instanceof Error?e:new Error(String(e))),[]}}function ks(n){return{enabled:(n.MEMINDEX_REDACT_ENABLED??j.get("MEMINDEX_REDACT_ENABLED"))==="true",disabledBuiltinPatterns:(n.MEMINDEX_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:oo(n.MEMINDEX_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:n.MEMINDEX_REDACT_LOG_MATCHES==="true"}}var ye=null,Ps=0,io=5e3,ot=null,xs=!1,Te=!1,Xs={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1};function ao(n){if(!(0,we.existsSync)(n))return null;try{return(0,we.readFileSync)(n,"utf-8")}catch{return""}}function co(n){if(n===null)return!1;try{let e=JSON.parse(Oe(n));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function lo(n,e){return process.env.MEMINDEX_REDACT_ENABLED==="false"?e:(xs||(xs=!0,_.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:n,using:ot?.enabled?"the last configuration that loaded":"the built-in patterns"})),ot?.enabled?ot:Xs)}function Dt(n=ae){let e=Date.now();if(ye&&e-Ps<io)return ye;let t=Te;Te=!0;try{let s=j.loadFromFile(n),r=ks(s),o=ao(n);return co(o)?ye=lo(n,r):(ye=r,ot=r),Ps=e,ye}finally{Te=t}}function Fs(n){let e=it(n,Xs).redacted;if(Te)return e;Te=!0;try{let t=(0,we.existsSync)(ae)?Dt():ks(process.env);return it(e,{...t,logMatches:!1}).redacted}finally{Te=!1}}var la=new RegExp(`^(${ge}Bearer${ge})${de}`,"i");var ua=new RegExp(`^${Me}{8,}$`);var yt=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(yt||{}),Ct=null;function Q(n){return n.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function uo(n){return"  "+n.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var Lt=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let t=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let s=J.logsDir();(0,U.mkdirSync)(J.dataDir(),{recursive:!0,mode:448}),(0,U.chmodSync)(J.dataDir(),448),(0,U.mkdirSync)(s,{recursive:!0,mode:448}),(0,U.chmodSync)(s,448),this.logFilePath=(0,$s.join)(s,`memindex-${e}.log`),this.logFd=(0,U.openSync)(this.logFilePath,"a",384),(0,U.chmodSync)(this.logFilePath,384),this.logFileInitialized=!0}catch(s){t&&console.error("[LOGGER] Failed to initialize log file:",s instanceof Error?s.message:String(s)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,U.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,t){if(this.logFd!==null){let s=!1;try{let r=(0,U.fstatSync)(this.logFd),o=(0,U.statSync)(e);s=r.ino===o.ino&&r.dev===o.dev}catch{}s||this.closeLogFd()}this.logFd===null&&(this.logFd=(0,U.openSync)(e,"a",384));try{let s=Buffer.from(t,"utf8");for(;s.length>0;){let r=(0,U.writeSync)(this.logFd,s);if(r<=0)throw new Error("log write accepted 0 bytes");s=s.subarray(r)}}catch(s){throw this.closeLogFd(),s}}getLevel(){if(this.level===null)try{let e=J.settings();if((0,U.existsSync)(e)){let t=me(pe(e)),s=(t.MEMINDEX_LOG_LEVEL||t.AGENT_MEM_LOG_LEVEL||"INFO").toString().toUpperCase();this.level=yt[s]??1}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,t,s=6){let r=new WeakSet,o=(i,a)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let d=i.toJSON,c=typeof d=="function"?d.call(i):i;if(typeof c=="bigint")return`${c}n`;if(c===null||typeof c!="object")return c;if(r.has(c))return"[Circular]";if(a>=s)return Array.isArray(c)?"[Array]":"[Object]";r.add(c);try{if(Array.isArray(c))return c.map(u=>o(u,a+1));let l={};for(let u of Object.keys(c))try{l[u]=o(c[u],a+1)}catch{l[u]="[unreadable]"}return l}finally{r.delete(c)}};try{return JSON.stringify(o(e,0),null,t)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let t=Object.keys(e);return t.length===0?"{}":t.length<=3?this.safeStringify(e):`{${t.length} keys: ${t.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,t){if(!t)return e;let s=t;if(typeof t=="string")try{s=JSON.parse(t)}catch{s=t}if(s===null)return e;if(e==="Bash"&&s.command)return`${e}(${s.command})`;if(s.file_path)return`${e}(${s.file_path})`;if(s.notebook_path)return`${e}(${s.notebook_path})`;if(e==="Glob"&&s.pattern)return`${e}(${s.pattern})`;if(e==="Grep"&&s.pattern)return`${e}(${s.pattern})`;if(s.url)return`${e}(${s.url})`;if(s.query)return`${e}(${s.query})`;if(e==="Task"){if(s.subagent_type)return`${e}(${s.subagent_type})`;if(s.description)return`${e}(${s.description})`}return e==="Skill"&&s.skill?`${e}(${s.skill})`:e==="LSP"&&s.operation?`${e}(${s.operation})`:e}formatTimestamp(e){let t=e.getFullYear(),s=String(e.getMonth()+1).padStart(2,"0"),r=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),d=String(e.getMilliseconds()).padStart(3,"0");return`${t}-${s}-${r} ${o}:${i}:${a}.${d}`}log(e,t,s,r,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),a=yt[e].padEnd(5),d=t.padEnd(6),c="";r?.correlationId?c=`[${Q(String(r.correlationId))}] `:r?.sessionId&&(c=`[session-${Q(String(r.sessionId))}] `);let l="";o!=null&&(o instanceof Error?(l=` ${Q(o.message)}`,this.getLevel()===0&&o.stack&&(l+=`
${uo(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?l=`
`+this.safeStringify(o,2):l=" "+Q(this.formatData(o)));let u="";if(r){let{sessionId:p,memorySessionId:m,correlationId:g,...L}=r;Object.keys(L).length>0&&(u=` {${Object.entries(L).map(([T,S])=>typeof S!="object"||S===null||S instanceof Error||S instanceof Date?`${Q(T)}=${Q(String(S))}`:`${Q(T)}=${Q(Array.isArray(S)?this.safeStringify(S):this.formatData(S))}`).join(", ")}}`)}let E=Fs(`[${i}] [${a}] [${d}] ${c}${Q(s)}${u}${l}`);if(this.logFilePath)try{this.appendLine(this.logFilePath,E+`
`)}catch(p){let m=p instanceof Error?p:new Error(String(p));_e(`[LOGGER] Failed to write to log file: ${m.message}
${m.stack??""}
`)}else _e(E+`
`)}debug(e,t,s,r){this.log(0,e,t,s,r)}info(e,t,s,r){this.log(1,e,t,s,r)}warn(e,t,s,r){this.log(2,e,t,s,r)}setErrorSink(e){Ct=e}error(e,t,s,r){this.log(3,e,t,s,r),this.routeErrorToSink(t,s,r)}routeErrorToSink(e,t,s){try{if(!Ct||!(s instanceof Error))return;Ct(s)}catch{}}dataIn(e,t,s,r){this.info(e,`\u2192 ${t}`,s,r)}dataOut(e,t,s,r){this.info(e,`\u2190 ${t}`,s,r)}success(e,t,s,r){this.info(e,`\u2713 ${t}`,s,r)}failure(e,t,s,r){this.error(e,`\u2717 ${t}`,s,r)}},_=new Lt;function Bs(n){try{return new URL(n).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var Mt=require("crypto"),Hs=require("fs"),Z=require("os"),F=require("path");var Eo=4e4,_o=9e3,po=["/tmp","/private/tmp","/var/folders","/private/var/folders"],js="60";function Ue(n){let e=(0,F.resolve)(n),t=[],s=e;for(;;)try{return(0,F.join)(Hs.realpathSync.native(s),...t.reverse())}catch{let r=(0,F.dirname)(s);if(r===s)return e;t.push((0,F.basename)(s)),s=r}}function mo(n,e){let t=Ue(e);return n===t||n.startsWith(t.endsWith(F.sep)?t:t+F.sep)}function fo(n,e=(0,Z.homedir)()){let t=Ue(n),s=Ue(e);return(process.platform==="win32"?[(0,Z.tmpdir)()]:[(0,Z.tmpdir)(),...po]).some(o=>Ue(o)!==s&&mo(t,o))}function vt(n=process.env,e=(0,Z.homedir)()){return n.MEMINDEX_TEST_FORBIDDEN_DATA_DIR?!0:fo(Ae(n,e),e)}var Ws=39e3,To=500,go=500;function Gs(n){return(0,Mt.createHash)("sha256").update(F.win32.resolve(n).toLowerCase()).digest().readUInt32BE(0)%To}function So(n=process.platform,e=(0,Z.homedir)()){return n==="win32"?Ws+Gs(e):38700+(process.getuid?.()??77)%100}function wt(n=process.platform,e=(0,Z.homedir)()){return n==="win32"?Ws+go+Gs(e):38877+(process.getuid?.()??77)%100}function No(n){let e=(0,Mt.createHash)("sha256").update(Ue(n)).digest();return Eo+e.readUInt32BE(0)%_o}function Ks(n=process.env,e=(0,Z.homedir)()){return vt(n,e)?No(Ae(n,e)):So(process.platform,e)}var ho=new Set(["xiaomi/mimo-v2-flash:free"]);function Ys(n){return typeof n=="boolean"?String(n):n}var Io=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]);function Ro(n){let e=process.env.MEMINDEX_ENV_FILE??(0,W.join)((0,W.dirname)(n),".env");try{return(0,ee.existsSync)(e)?!!(0,Js.parseEnv)(Oe((0,ee.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function bo(n,e){let t=n.MEMINDEX_MODEL;return typeof t!="string"||!Io.has(t.trim())?!1:(typeof n.MEMINDEX_CLAUDE_AUTH_METHOD=="string"?n.MEMINDEX_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!process.env.ANTHROPIC_BASE_URL&&!Ro(e)}function Oo(n){let e=n.MEMINDEX_OPENROUTER_MODEL;if(typeof e!="string"||!ho.has(e.trim()))return!1;let t=typeof n.MEMINDEX_OPENROUTER_BASE_URL=="string"?n.MEMINDEX_OPENROUTER_BASE_URL.trim():"";return t===""||Bs(t)}var Vs=18e4,qs=[{key:"MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-conversation-budget-migrated-v1"},{key:"MEMINDEX_REDACT_ENABLED",legacy:"false",markerTag:"redaction-default-migrated-v1"},{key:"MEMINDEX_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1"},{key:"MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1"}];function Qs(n,e){return(0,W.join)((0,W.dirname)(n),`.${(0,W.basename)(n)}.${e.markerTag}`)}function Ut(n,e){try{(0,ee.writeFileSync)(Qs(n,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var zs=new Set,j=class{static DEFAULTS={MEMINDEX_MEMORY_SEARCH_HOOK_ENABLED:"true",MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED:"true",MEMINDEX_MEMORY_WATCH_ROOTS:"",MEMINDEX_MODEL:"haiku",MEMINDEX_CONTEXT_OBSERVATIONS:"50",MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES:"false",MEMINDEX_CONTEXT_PROJECTS:"current",MEMINDEX_WORKER_PORT:String(Ks()),MEMINDEX_WORKER_HOST:"127.0.0.1",MEMINDEX_QUEUE_ENGINE:"sqlite",MEMINDEX_REDIS_URL:"",MEMINDEX_REDIS_HOST:"127.0.0.1",MEMINDEX_REDIS_PORT:"6379",MEMINDEX_REDIS_MODE:"external",MEMINDEX_QUEUE_REDIS_PREFIX:`memindex_${process.env.MEMINDEX_WORKER_PORT??String(38700+(process.getuid?.()??77)%100)}`,MEMINDEX_WORKER_HEARTBEAT_STALE_MS:"120000",MEMINDEX_ALLOWED_ORIGINS:"",MEMINDEX_PUBLIC_URL:"",MEMINDEX_API_TIMEOUT_MS:String(ws(st.API_REQUEST)),MEMINDEX_SESSION_INIT_TIMEOUT_MS:String(vs()),MEMINDEX_IDLE_EXIT_SEC:vt()?js:"0",MEMINDEX_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",MEMINDEX_SKIP_BASH_PATTERNS:"",MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS:"false",MEMINDEX_SKIP_AGENT_TYPES:"",MEMINDEX_CAPTURE_ADVISOR_CALLS:"false",MEMINDEX_PROVIDER:"claude",MEMINDEX_PROVIDER_BY_SOURCE:"",MEMINDEX_OBSERVER_ENABLED:"true",MEMINDEX_DISABLE_SUMMARY:"false",MEMINDEX_CODEX_MODEL:"",MEMINDEX_CODEX_PATH:"codex",MEMINDEX_CODEX_REASONING_EFFORT:"low",MEMINDEX_CODEX_MAX_CONCURRENT_AGENTS:"2",MEMINDEX_CODEX_OBSERVATION_BATCH_SIZE:"8",MEMINDEX_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",MEMINDEX_CLAUDE_AUTH_METHOD:"subscription",MEMINDEX_GEMINI_API_KEY:"",MEMINDEX_GEMINI_API_KEYS:"",MEMINDEX_GEMINI_MODEL:"gemini-flash-latest",MEMINDEX_GEMINI_RATE_LIMITING_ENABLED:"true",MEMINDEX_OPENROUTER_API_KEY:"",MEMINDEX_OPENROUTER_API_KEYS:"",MEMINDEX_OPENROUTER_MODEL:"cohere/north-mini-code:free",MEMINDEX_OPENROUTER_BASE_URL:"",MEMINDEX_OPENROUTER_TEMPERATURE:"",MEMINDEX_OPENROUTER_SITE_URL:"",MEMINDEX_OPENROUTER_APP_NAME:"memindex",MEMINDEX_OPENROUTER_EXTRA_BODY:"",MEMINDEX_OPENROUTER_REASONING_EFFORT:"",MEMINDEX_OPENAI_COMPAT_PRESET:"",MEMINDEX_OPENAI_COMPAT_API_KEY:"",MEMINDEX_OPENAI_COMPAT_API_KEYS:"",MEMINDEX_OPENAI_COMPAT_BASE_URL:"",MEMINDEX_OPENAI_COMPAT_MODEL:"",MEMINDEX_QUOTA_FALLBACK_PROVIDER:"claude",MEMINDEX_QUOTA_FALLBACK_MODEL:"",MEMINDEX_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",MEMINDEX_QUOTA_THRESHOLD_OVERAGE:"0.95",MEMINDEX_DATA_DIR:(0,W.join)((0,Pe.homedir)(),".memindex"),MEMINDEX_SNAPSHOT_ENABLED:"true",MEMINDEX_SNAPSHOT_INTERVAL_HOURS:"24",MEMINDEX_SNAPSHOT_KEEP:"7",MEMINDEX_LOG_LEVEL:"INFO",MEMINDEX_LOG_RETENTION_DAYS:"30",MEMINDEX_PYTHON_VERSION:"3.13",CLAUDE_CODE_PATH:"",MEMINDEX_CLAUDE_CONFIG_DIR:"",MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR:"",MEMINDEX_MODE:"code",MEMINDEX_CONTEXT_SHOW_READ_TOKENS:"false",MEMINDEX_CONTEXT_SHOW_WORK_TOKENS:"false",MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT:"false",MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT:"true",MEMINDEX_CONTEXT_OBSERVATION_TYPES:"",MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS:"",MEMINDEX_CONTEXT_FULL_COUNT:"0",MEMINDEX_CONTEXT_FULL_FIELD:"narrative",MEMINDEX_CONTEXT_SESSION_COUNT:"10",MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY:"true",MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE:"false",MEMINDEX_CONTEXT_MAIN_AGENT_ONLY:"true",MEMINDEX_BRANCH_MEMORY_ENABLED:"true",MEMINDEX_BRANCH_ACTIVE_DAYS:"14",MEMINDEX_SEND_BRANCH_TO_HOSTING:"true",MEMINDEX_REINFORCE_ALPHA:"0",MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",MEMINDEX_WELCOME_HINT_ENABLED:"true",MEMINDEX_WORK_STATE_ENABLED:"true",MEMINDEX_FILE_READ_GATE_ENABLED:"true",MEMINDEX_ENDLESS_MODE_ENABLED:"true",MEMINDEX_FOLDER_CLAUDEMD_ENABLED:"false",MEMINDEX_FOLDER_USE_LOCAL_MD:"false",MEMINDEX_TRANSCRIPTS_ENABLED:"true",MEMINDEX_TRANSCRIPTS_CONFIG_PATH:(0,W.join)((0,Pe.homedir)(),".memindex","transcript-watch.json"),MEMINDEX_CODEX_TRANSCRIPT_INGESTION:"false",MEMINDEX_CODEX_SUBAGENT_INGESTION:"false",MEMINDEX_MAX_CONCURRENT_AGENTS:"2",MEMINDEX_SKILLS_DISABLED:"",MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS:"100000",MEMINDEX_OBSERVER_CONTEXT_WINDOW:"",MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS:"4096",MEMINDEX_OBSERVE_BARE_PROMPTS:"false",MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD:"3",MEMINDEX_REDACT_ENABLED:"true",MEMINDEX_REDACT_DISABLED_BUILTINS:"",MEMINDEX_REDACT_CUSTOM_PATTERNS:"[]",MEMINDEX_REDACT_LOG_MATCHES:"false",MEMINDEX_EXCLUDED_PROJECTS:"",MEMINDEX_PROJECT_ENVIRONMENTS:"[]",MEMINDEX_FOLDER_MD_EXCLUDE:"[]",MEMINDEX_FOLDER_MD_SKELETON_DENYLIST:"[]",MEMINDEX_SEMANTIC_INJECT:"auto",MEMINDEX_SEMANTIC_INJECT_LIMIT:"5",MEMINDEX_SEMANTIC_INJECT_FORMAT:"narrative",MEMINDEX_TIER_ROUTING_ENABLED:"true",MEMINDEX_TIER_SIMPLE_MODEL:"haiku",MEMINDEX_TIER_SUMMARY_MODEL:"",MEMINDEX_TIER_FAST_MODEL:"haiku",MEMINDEX_TIER_SMART_MODEL:"sonnet",MEMINDEX_CHROMA_ENABLED:"true",MEMINDEX_CHROMA_MODE:"local",MEMINDEX_CHROMA_HOST:"127.0.0.1",MEMINDEX_CHROMA_PORT:"8000",MEMINDEX_CHROMA_SSL:"false",MEMINDEX_CHROMA_API_KEY:"",MEMINDEX_CHROMA_TENANT:"default_tenant",MEMINDEX_CHROMA_DATABASE:"default_database",MEMINDEX_CHROMA_PREWARM_TIMEOUT_MS:"120000",MEMINDEX_CHROMA_MUTATION_TIMEOUT_MS:"600000",MEMINDEX_CHROMA_MAX_PENDING_MUTATIONS:"5000",MEMINDEX_CHROMA_MEMORY_LIMIT_MB:"2048",MEMINDEX_CHROMA_EMBEDDING_FUNCTION:"default",MEMINDEX_CHROMA_UVX_PATH:"",MEMINDEX_SEARCH_RECENCY_DAYS:"90",MEMINDEX_HOSTING_OFFER:"true",MEMINDEX_CLOUD_SYNC_TOKEN:"",MEMINDEX_CLOUD_SYNC_USER_ID:"",MEMINDEX_CLOUD_SYNC_HUB_URL:"",MEMINDEX_CLOUD_SYNC_DEVICE_ID:"",MEMINDEX_CLOUD_SYNC_DEVICE_NAME:(0,Pe.hostname)(),MEMINDEX_CLOUD_SYNC_WS:"true",MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",MEMINDEX_LLM_TIMEOUT_MS:String(Vs),MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS:String(Vs),MEMINDEX_TV_TOKEN:"",MEMINDEX_AUTH_MODE:"api-key",MEMINDEX_RUNTIME:"worker",MEMINDEX_SERVER_URL:`http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT??String(wt())}`,MEMINDEX_SERVER_API_KEY:"",MEMINDEX_SERVER_PROJECT_ID:"",MEMINDEX_SERVER_BETA_URL:`http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT??String(wt())}`,MEMINDEX_SERVER_BETA_API_KEY:"",MEMINDEX_SERVER_BETA_PROJECT_ID:"",MEMINDEX_JIRA_BASE_URL:"",MEMINDEX_JIRA_EMAIL:"",MEMINDEX_JIRA_API_TOKEN:"",MEMINDEX_DEDUP_ENABLED:"false",MEMINDEX_DEDUP_COSINE_THRESHOLD:"0.80",MEMINDEX_DEDUP_IDF_VETO_DF:"10",MEMINDEX_DEDUP_MIN_SHARED_TOKENS:"2",MEMINDEX_DEDUP_MIN_PROJECT_DOCS:"10",MEMINDEX_DEDUP_MAX_SCAN:"2000",MEMINDEX_DEDUP_MAX_BACKFILL_ROWS:"50000",MEMINDEX_TOOL_USES_RETENTION_DAYS:"0",MEMINDEX_WORKER_AUTOSTART:"true",MEMINDEX_PROJECT_NAME_SOURCE:"path"};static getAllDefaults(){return{...this.DEFAULTS}}static get(e){let t=process.env[e]??this.DEFAULTS[e];return e==="MEMINDEX_WORKER_HOST"?this.normalizeWorkerHost(t):e==="MEMINDEX_DATA_DIR"?G(t):t}static normalizeWorkerHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,t){let s=t?this.applyEnvOverrides(e):e;s.MEMINDEX_WORKER_HOST=this.normalizeWorkerHost(s.MEMINDEX_WORKER_HOST);let r=s.MEMINDEX_DATA_DIR?.trim();return r&&s.MEMINDEX_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.MEMINDEX_TRANSCRIPTS_CONFIG_PATH&&(s.MEMINDEX_TRANSCRIPTS_CONFIG_PATH=(0,W.join)(G(r),"transcript-watch.json")),s}static getInt(e){let t=this.get(e);return parseInt(t,10)}static applyEnvOverrides(e){let t={...e};for(let s of Object.keys(this.DEFAULTS))process.env[s]!==void 0&&(t[s]=process.env[s]);return t}static loadFromFile(e,t=!0,s={}){try{if(!(0,ee.existsSync)(e)){let E=this.getAllDefaults();if(!s.readOnly)try{B(e,E,{mode:384});for(let p of qs)Ut(e,p);console.warn("[SETTINGS] Created settings file with defaults:",e)}catch(p){console.warn("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,p instanceof Error?p.message:String(p))}return this.finalizeSettings(E,t)}let r=(0,ee.readFileSync)(e,"utf-8"),o=It(r),i=me(o),a=i!==o,d=Qe(i),c=As(o),l=a&&Object.keys(c).some(E=>E!=="env");if(a&&!l&&!s.readOnly)try{B(e,d,{mode:384}),console.warn("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(E){console.warn("[SETTINGS] Failed to auto-migrate settings file:",e,E instanceof Error?E.message:String(E))}if(bo(d,e)){let E=String(d.MEMINDEX_MODEL).trim();if(d={...d,MEMINDEX_MODEL:this.DEFAULTS.MEMINDEX_MODEL},!s.readOnly)try{B(e,l?{...c,env:d}:d,{mode:384}),console.warn(`[SETTINGS] Migrated Claude model off the pinned ${E} to ${this.DEFAULTS.MEMINDEX_MODEL}:`,e)}catch(p){console.warn("[SETTINGS] Failed to migrate the pinned Claude model:",e,p instanceof Error?p.message:String(p))}}if(Oo(d)){let E=String(d.MEMINDEX_OPENROUTER_MODEL).trim();if(d={...d,MEMINDEX_OPENROUTER_MODEL:this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL},!s.readOnly)try{B(e,l?{...c,env:d}:d,{mode:384}),console.warn(`[SETTINGS] Migrated OpenRouter model off the retired default ${E} to ${this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL}:`,e)}catch(p){console.warn("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,p instanceof Error?p.message:String(p))}}for(let E of qs)if(!(0,ee.existsSync)(Qs(e,E))){if(Ys(d[E.key])!==E.legacy){s.readOnly||Ut(e,E);continue}if(d={...d,[E.key]:this.DEFAULTS[E.key]},!s.readOnly)try{B(e,l?{...c,env:d}:d,{mode:384}),Ut(e,E);let p=E.key.endsWith("_MS")?"ms":"";console.warn(`[SETTINGS] Migrated ${E.key} off the old ${E.legacy}${p} default to ${this.DEFAULTS[E.key]}${p}:`,e)}catch(p){let m=`${E.key}\0${e}`;zs.has(m)||(zs.add(m),console.warn(`[SETTINGS] Failed to migrate ${E.key}; using the new default in memory (reported once per process):`,e,p instanceof Error?p.message:String(p)))}}let u={...this.DEFAULTS};for(let E of Object.keys(this.DEFAULTS))d[E]!==void 0&&(u[E]=Ys(d[E]));return this.finalizeSettings(u,t)}catch(r){console.warn("[SETTINGS] Failed to load settings, using defaults:",e,r instanceof Error?r.message:String(r));let o=this.getAllDefaults();return this.finalizeSettings(o,t)}}};var Pt=require("node:child_process");function xt(n,e,t){return(0,Pt.spawn)(n,e??[],{...t,windowsHide:!0})}var Ao=new Set([".cmd",".bat"]),Do=new Set([".exe",".com"]),va=new Set([...Do,...Ao]);var te=require("fs");var en=require("os"),w=require("path");var at=class extends Error{};function xe(n){let e=(0,w.resolve)(n);try{return(0,te.lstatSync)(e).isSymbolicLink()?(0,w.join)(xe((0,w.dirname)(e)),(0,w.basename)(e)):(0,te.realpathSync)(e)}catch{let t=(0,w.dirname)(e);return t===e?e:(0,w.join)(xe(t),(0,w.basename)(e))}}function tn(n){try{return(0,te.realpathSync)((0,w.resolve)(n))}catch{return xe(n)}}var sn=["MEMINDEX_DATA_DIR","AGENT_MEM_DATA_DIR"];function Co(n){let e=[];for(let t of[".memindex",".agent-mem"])try{let s=JSON.parse((0,te.readFileSync)((0,w.join)(n,t,"settings.json"),"utf8").replace(/^\uFEFF/,""));for(let r of[s,s?.env])if(!(!r||typeof r!="object"))for(let o of sn)typeof r[o]=="string"&&r[o]&&e.push(r[o])}catch{}return e}function yo(){let n=(0,en.homedir)(),e=[w.sep,n,(0,w.join)(n,".memindex"),(0,w.join)(n,".agent-mem")];try{e.push(J.dataDir())}catch{}for(let t of sn){let s=process.env[t];s&&e.push(s)}return e.push(...Co(n).map(t=>G(t))),[...new Set(e.flatMap(t=>[(0,w.resolve)(t),xe(t),tn(t)]))]}var Zs=(n,e)=>n.startsWith(e.endsWith(w.sep)?e:e+w.sep);function Lo(n,e){let t=(0,w.resolve)(n),s=xe(n);if(!Zs(s,tn(e)))throw new at(`Refused to remove ${t}: it is not inside ${(0,w.resolve)(e)}.`);for(let r of yo())for(let o of[t,s])if(o===r||Zs(r,o))throw new at(`Refused to remove ${t}: it is or holds ${r}.`);return t}function nn(n,e){(0,te.rmSync)(Lo(n,e),{recursive:!0,force:!0})}var Bt=require("fs"),ln=ht(require("path"),1);var Mo=["CLAUDECODE_","CLAUDE_CODE_"],vo=new Set(["CLAUDECODE","CLAUDE_CODE_SESSION","CLAUDE_CODE_ENTRYPOINT","MCP_SESSION_ID"]),wo=new Set(["NODE_USE_ENV_PROXY","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY","http_proxy","https_proxy","all_proxy","no_proxy","npm_config_proxy","npm_config_https_proxy","npm_config_noproxy"]),Uo=new Set(["CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_GIT_BASH_PATH","CLAUDE_CODE_TMPDIR","CLAUDE_CODE_PATH","CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY","CLAUDE_CODE_SKIP_BEDROCK_AUTH","CLAUDE_CODE_SKIP_VERTEX_AUTH","CLAUDE_CODE_SKIP_FOUNDRY_AUTH","ANTHROPIC_BEDROCK_BASE_URL","AWS_REGION","AWS_PROFILE","AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_SESSION_TOKEN","ANTHROPIC_VERTEX_PROJECT_ID","CLOUD_ML_REGION","GOOGLE_APPLICATION_CREDENTIALS",...wo]);function ce(n=process.env){let e={};for(let[t,s]of Object.entries(n))if(s!==void 0){if(Uo.has(t)){e[t]=s;continue}vo.has(t)||Mo.some(r=>t.startsWith(r))||(e[t]=s)}return e}var dt=require("child_process"),on=require("fs");var kt="utc:";function an(n){return`${kt}${n}`}var Po=5e3,rn=new Map,Xt=0;function Ft(n,e,t){if(t.status!==0)return null;if(typeof t.stdout!="string")return _.warn("SYSTEM","captureProcessStartToken: start-token probe returned no stdout",{pid:e,source:n,status:t.status}),null;let s=t.stdout.trim();return s.length>0?s:null}function xo(n){Xt+=1;let e=(0,dt.spawnSync)("powershell.exe",["-NoProfile","-NonInteractive","-Command",`(Get-CimInstance Win32_Process -Filter "ProcessId=${n}").CreationDate.ToString('yyyyMMddHHmmss.ffffff')`],{encoding:"utf-8",timeout:5e3,windowsHide:!0,env:{...ce(process.env),LC_ALL:"C",LANG:"C",TZ:"UTC"}});return Ft("powershell-cim",n,e)}function ko(n,e=!1){if(!e){let s=rn.get(n);if(s&&(n===process.pid||Date.now()-s.capturedAtMs<Po))return s.token}let t=null;try{t=xo(n)}catch(s){_.debug("SYSTEM","captureProcessStartToken: powershell CIM lookup failed",{pid:n,error:s instanceof Error?s.message:String(s)}),t=null}return(t!==null||n!==process.pid)&&rn.set(n,{token:t,capturedAtMs:Date.now()}),t}function Xo(n,e){if(!Number.isInteger(n)||n<=0)return null;if(process.platform==="linux"){Xt+=1;try{let t=(0,on.readFileSync)(`/proc/${n}/stat`,"utf-8"),s=t.lastIndexOf(") ");if(s<0)return null;let o=t.slice(s+2).split(" ")[19];return o&&/^\d+$/.test(o)?o:null}catch(t){return _.debug("SYSTEM","captureProcessStartToken: /proc read failed",{pid:n,error:t instanceof Error?t.message:String(t)}),null}}if(process.platform==="win32")return ko(n,e);Xt+=1;try{let t=(0,dt.spawnSync)("ps",["-p",String(n),"-o","lstart="],{encoding:"utf-8",timeout:2e3,env:{...ce(process.env),LC_ALL:"C",LANG:"C",TZ:"UTC"}}),s=Ft("ps-lstart",n,t);return s===null?null:an(s)}catch(t){return _.debug("SYSTEM","captureProcessStartToken: ps exec failed",{pid:n,error:t instanceof Error?t.message:String(t)}),null}}function Fo(n,e){let t=Xo(n,!0);if(t===null||!t.startsWith(kt)||e.startsWith(kt))return t;try{let s=(0,dt.spawnSync)("ps",["-p",String(n),"-o","lstart="],{encoding:"utf-8",timeout:2e3,env:{...ce(process.env),LC_ALL:"C",LANG:"C"}});return Ft("ps-lstart",n,s)}catch{return null}}function $t(n,e){if(e===null)return!0;let t=Fo(n,e);return t===null?!0:t===e}var dn=require("child_process");var cn=require("util");var ja=(0,cn.promisify)(dn.execFile);var rd=J.supervisorRegistry();function Bo(n){if(!Number.isInteger(n)||n<0||n===0)return!1;try{return process.kill(n,0),!0}catch(e){if(e instanceof Error){let t=e.code;return t==="EPERM"?!0:(_.debug("SYSTEM","PID check failed",{pid:n,code:t}),!1)}return _.warn("SYSTEM","PID check threw non-Error",{pid:n,error:String(e)}),!1}}function Ho(n){if(!n||!Bo(n.pid))return!1;if(!n.startToken)return!0;let e=$t(n.pid,n.startToken);return e||_.debug("SYSTEM","verifyPidFileOwnership: start-token mismatch (PID reused)",{pid:n.pid,stored:n.startToken}),e}var jo={platform:process.platform,readCommandLine:n=>(0,Bt.readFileSync)(`/proc/${n}/cmdline`,"utf-8")};function un(n,e=jo){if(!Ho(n))return!1;if(n.startToken||e.platform!=="linux")return!0;let t;try{t=e.readCommandLine(n.pid)}catch(r){return _.debug("SYSTEM","Could not read the command line of a token-less worker PID; trusting the live PID",{pid:n.pid,error:r instanceof Error?r.message:String(r)}),!0}let s=t.split("\0").some(r=>ln.default.basename(r)==="worker-service.cjs");return s||_.debug("SYSTEM","Token-less worker PID now belongs to another program (PID reused)",{pid:n.pid}),s}var od=180*1e3;var En=".chroma-restore-pending";var Wo=require("bun:sqlite");var _n=5e3,Go=4194304,K=72,Ko="npx memindex@latest update",ct=66;function $(n){let e=n.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}var ke=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}};function Ne(n,e){n.run(`PRAGMA busy_timeout = ${_n}`);let t=$(n);if(!(t<=e))throw new ke(`Your memory database is newer than this MemIndex (schema v${t}, this plugin knows v${e}), so memory is not being saved. Update the plugin: ${Ko}`)}function Yo(n,e,t){Ne(n,e),$(n)<t&&n.run(`PRAGMA user_version = ${t}`)}function pn(n,e,t){Ne(n,e);let s=t;try{let r=n.prepare("SELECT MAX(version) AS newest FROM schema_versions");try{let o=r.get();o?.newest&&(s=Math.max(t,Math.min(o.newest,e)))}finally{r.finalize()}}catch{}$(n)<s&&n.run(`PRAGMA user_version = ${s}`)}function mn(n,e,t){n.transaction(()=>Yo(n,e,t)).immediate()}function Vo(n){let e=n.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function Se(n,e,t){try{n.run(e)}catch(s){let r=s instanceof Error?s:new Error(String(s));throw _.warn("DB",`Failed to apply SQLite pragma ${t}`,{sql:e},r),s}}function lt(n,e={}){let{busyTimeoutMs:t=_n,enableWal:s=!0,enableIncrementalAutoVacuum:r=!0}=e;Se(n,`PRAGMA busy_timeout = ${t}`,"busy_timeout"),Se(n,"PRAGMA foreign_keys = ON","foreign_keys"),Se(n,"PRAGMA synchronous = NORMAL","synchronous"),Se(n,`PRAGMA journal_size_limit = ${Go}`,"journal_size_limit"),r&&!Vo(n)&&Se(n,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),s&&Se(n,"PRAGMA journal_mode = WAL","journal_mode")}var Sn=["sdk_sessions","observations","session_summaries","user_prompts"],qo=/^memindex-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db$/,zo=2147483647;function Xe(n=Date.now()){return new Date(n).toISOString().replace(/[:.]/g,"-")}function fn(n,e){return Number.isFinite(n)&&n>0?n:e}function Jo(n){return Object.fromEntries(Sn.map(e=>{let t=n.query(`SELECT COUNT(*) AS count FROM ${e}`).get();return[e,t.count]}))}function Ht(n,e){let t=new Fe.Database(n,{readonly:!0});try{let s=t.query("PRAGMA integrity_check").all();if(s.length!==1||s[0].integrity_check!=="ok")throw new Error(`Snapshot failed its integrity check: ${n}`);let r=$(t);if(r>K)throw new Error(`Snapshot comes from a newer MemIndex (schema ${r}); this version understands up to ${K}`);let o=Jo(t);for(let i of Sn)if(e&&o[i]!==e[i])throw new Error(`Snapshot row count differs for ${i}`);return o}finally{t.close()}}function Tn(n,e){let t=new Fe.Database(n,{readonly:!0});try{t.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL"),t.query("VACUUM INTO ?").run(e),(0,D.chmodSync)(e,384)}finally{t.close()}}function gn(n=De()){(0,D.mkdirSync)(n,{recursive:!0,mode:448});let e=new Fe.Database((0,P.join)(n,".snapshot-lifecycle.db"),{create:!0});try{e.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE")}catch{throw e.close(),new Error("A snapshot, restore or worker startup is in progress. Try again when it finishes.")}return()=>e.close()}function Qo(n=De(),e=0){(0,D.mkdirSync)(n,{recursive:!0,mode:448});let t=new Fe.Database((0,P.join)(n,".worker-database-lifecycle.db"),{create:!0});try{t.exec(`PRAGMA busy_timeout=${e}; BEGIN EXCLUSIVE`)}catch{throw t.close(),new Error("The worker database is still open. Wait for worker shutdown to finish before restoring.")}return()=>t.close()}var Et=class{dataDir;dbPath;directory;enabled;intervalMs;keep;timer=null;stopped=!0;scheduledWork=null;snapshotChild=null;constructor(e={}){this.dataDir=(0,P.resolve)(e.dataDir??De()),this.dbPath=(0,P.join)(this.dataDir,fe),this.directory=(0,P.join)(this.dataDir,"snapshots");let t=j.loadFromFile((0,P.join)(this.dataDir,"settings.json"),!0,{readOnly:!0});this.enabled=e.enabled??t.MEMINDEX_SNAPSHOT_ENABLED!=="false",this.intervalMs=fn(e.intervalHours??Number(t.MEMINDEX_SNAPSHOT_INTERVAL_HOURS),24)*36e5,this.keep=Math.max(1,Math.floor(fn(e.keep??Number(t.MEMINDEX_SNAPSHOT_KEEP),7)))}list(){return(0,D.existsSync)(this.directory)?(0,D.readdirSync)(this.directory,{withFileTypes:!0}).flatMap(e=>{let t=qo.exec(e.name);if(!e.isFile()||!t)return[];let s=t[1].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,"T$1:$2:$3.$4Z");return!Number.isFinite(Date.parse(s))||Xe(Date.parse(s))!==t[1]?[]:[{path:(0,P.join)(this.directory,e.name),timestamp:s}]}).sort((e,t)=>t.timestamp.localeCompare(e.timestamp)):[]}takeSnapshot(){let e=gn(this.dataDir);try{return this.saveSnapshot()}finally{e()}}saveSnapshot(){(0,D.mkdirSync)(this.directory,{recursive:!0,mode:448});let e=process.env.MEMINDEX_SNAPSHOT_JOB_ID,t=e&&/^[0-9a-f-]{36}$/.test(e)?e:(0,ut.randomUUID)(),s=(0,P.join)(this.directory,`.snapshot-${t}.partial`);try{Tn(this.dbPath,s);let r=Ht(s),o=Date.now();for(;(0,D.existsSync)((0,P.join)(this.directory,`memindex-${Xe(o)}.db`));)o++;let i=(0,P.join)(this.directory,`memindex-${Xe(o)}.db`);(0,D.renameSync)(s,i);for(let a of this.list().slice(this.keep))(0,D.unlinkSync)(a.path);return _.info("DB","Memory snapshot saved",{path:i,counts:r}),{path:i,counts:r}}finally{(0,D.existsSync)(s)&&(0,D.unlinkSync)(s)}}assertWorkerStopped(){let e=(0,P.join)(this.dataDir,"worker.pid");if(!(0,D.existsSync)(e))return;let t;try{if(t=JSON.parse((0,D.readFileSync)(e,"utf8")),!Number.isInteger(t?.pid)||t.pid<=0)throw new Error("Invalid worker PID")}catch{throw new Error("Cannot check whether the worker is running. Stop the worker before restoring.")}if(un(t))throw new Error("The worker is running. Stop the worker before restoring.")}restore(e){let t=gn(this.dataDir),s;try{return this.assertWorkerStopped(),s=Qo(this.dataDir,15e3),this.restoreSnapshot(e)}finally{s?.(),t()}}restoreSnapshot(e){this.assertWorkerStopped();let t=e==="latest"?this.list()[0]?.path:(0,P.resolve)(e);if(!t)throw new Error("No local snapshots are available.");if((0,P.resolve)(t)===this.dbPath||!(0,D.lstatSync)(t).isFile())throw new Error("Choose a snapshot file, rather than the current database.");let s=Ht(t);(0,D.mkdirSync)(this.dataDir,{recursive:!0,mode:448});let r=(0,P.join)(this.dataDir,`.restore-${(0,ut.randomUUID)()}.partial`),o=[];try{Tn(t,r),Ht(r,s),this.assertWorkerStopped(),B((0,P.join)(this.dataDir,En),{pending:!0}),B((0,P.join)(this.dataDir,"chroma-sync-state.json"),{});let i=(0,P.join)(this.dataDir,"state","context-cache");(0,D.existsSync)(i)&&nn(i,this.dataDir);let a=null,d=["","-wal","-shm","-journal"];if(d.some(c=>(0,D.existsSync)(this.dbPath+c))){let c=Date.now();for(;d.some(l=>(0,D.existsSync)(`${this.dbPath}.before-restore-${Xe(c)}${l}`));)c++;a=`${this.dbPath}.before-restore-${Xe(c)}`;for(let l of d){let u=this.dbPath+l,E=a+l;(0,D.existsSync)(u)&&((0,D.renameSync)(u,E),o.push([u,E]))}}return(0,D.renameSync)(r,this.dbPath),{path:this.dbPath,previousPath:a}}catch(i){for(let[a,d]of o.reverse())(0,D.renameSync)(d,a);throw i}finally{(0,D.existsSync)(r)&&(0,D.unlinkSync)(r)}}start(){!this.enabled||!this.stopped||(this.stopped=!1,this.scheduledWork=this.runScheduled())}async stop(){this.stopped=!0,this.timer&&clearTimeout(this.timer),this.timer=null;let e=this.snapshotChild,t;e&&e.exitCode===null&&e.signalCode===null&&(e.kill("SIGTERM"),t=setTimeout(()=>e.kill("SIGKILL"),1e3),t.unref?.());try{await this.scheduledWork}finally{t&&clearTimeout(t)}}async runScheduled(){if(this.stopped)return;let e=this.intervalMs;try{let t=this.list()[0],s=t?Date.now()-Date.parse(t.timestamp):1/0;s>=this.intervalMs?await this.takeSnapshotInChild():e=this.intervalMs-s}catch(t){this.stopped||_.warn("DB","Memory snapshot failed; the worker will keep running",{},t instanceof Error?t:new Error(String(t)))}this.stopped||(this.timer=setTimeout(()=>{this.scheduledWork=this.runScheduled()},Math.min(e,zo)),this.timer.unref?.())}takeSnapshotInChild(){let e=(0,jt.fileURLToPath)(__IMPORT_META_URL__),t=e.endsWith(".ts")?(0,jt.fileURLToPath)(new URL("../worker-service.ts",__IMPORT_META_URL__)):e,s=/[\\/](?:\$bunfs|~BUN)[\\/]/.test(e),r=(0,ut.randomUUID)(),o=(0,P.join)(this.directory,`.snapshot-${r}.partial`);return new Promise((i,a)=>{let d=xt(process.execPath,s?["snapshot"]:[t,"snapshot"],{env:{...ce(process.env),MEMINDEX_DATA_DIR:this.dataDir,MEMINDEX_SNAPSHOT_KEEP:String(this.keep),MEMINDEX_SNAPSHOT_JOB_ID:r},stdio:["ignore","ignore","pipe"]});this.snapshotChild=d;let c="";d.stderr?.on("data",l=>{c=(c+String(l)).slice(-4096)}),d.once("error",a),d.once("close",l=>{this.snapshotChild===d&&(this.snapshotChild=null);try{(0,D.existsSync)(o)&&(0,D.unlinkSync)(o)}catch(u){a(u);return}l===0?i():a(new Error(`Snapshot subprocess failed (${l}): ${c.trim()}`))})})}};function Y(n){let e=n.projects?.length?n.projects:n.project?[n.project]:[];return[...new Set(e.filter(t=>t.trim().length>0))]}function V(n,e,t){let s=e.map(()=>"?").join(",");return t.includeMerged?{sql:`(${n}.project COLLATE NOCASE IN (${s}) OR ${n}.merged_into_project COLLATE NOCASE IN (${s}))`,params:[...e,...e]}:{sql:`${n}.project COLLATE NOCASE IN (${s})`,params:[...e]}}function Zo(n,e){if(e.length===0)return e;let t=e.map(r=>r.toLowerCase());if(t.some(r=>t.some(o=>o.startsWith(`${r}/`))))return e;let s=n.prepare(["sdk_sessions","observations","session_summaries"].map(r=>`SELECT DISTINCT project AS key FROM ${r}
     WHERE project COLLATE NOCASE >= ? AND project COLLATE NOCASE < ?`).join(" UNION "));try{let r=new Set(e);for(let o of e){let i=[`${o}/`,`${o}0`],a=s.all(...i,...i,...i);for(let d of a)r.add(d.key)}return[...r]}finally{s.finalize()}}function Wt(n,e){let t=Zo(n,Y({projects:e}));return t.length===0?[]:n.transaction(()=>{let s=new Set(t),r=i=>i.replace(/[A-Z]/g,a=>a.toLowerCase()),o=new Set(t.map(r));for(;;){let i=!1;for(let a of ei(n,[...s])){s.add(a);let d=r(a);o.has(d)||(o.add(d),i=!0)}if(!i)return[...s]}})()}function ei(n,e){let t=e.map((o,i)=>`?${i+1}`).join(","),s=[`SELECT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${t})`,`SELECT project FROM observations WHERE project COLLATE NOCASE IN (${t})`,`SELECT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${t})`,`SELECT project FROM session_summaries WHERE project COLLATE NOCASE IN (${t})`,`SELECT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${t})`,`SELECT candidates.key FROM (
        SELECT project AS key FROM observations WHERE merged_into_project COLLATE NOCASE IN (${t})
        UNION
        SELECT project AS key FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${t})
      ) candidates
      WHERE candidates.key COLLATE NOCASE NOT IN (${t})
        AND NOT EXISTS (
        SELECT 1 FROM observations
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM observations WHERE merged_into_project COLLATE NOCASE IN (${t})
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM session_summaries
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${t})
        )
      )`],r=n.prepare(s.join(" UNION "));try{return r.all(...e).map(i=>i.key)}finally{r.finalize()}}var _t=class extends Error{constructor(t,s=500,r,o){super(t);this.statusCode=s;this.code=r;this.details=o;this.name="AppError"}statusCode;code;details};var ti=/^\d{4}-\d{2}-\d{2}$/,si=/^(\d{4})-(\d{2})-(\d{2})/,ni=1440*60*1e3;function q(n,e){if(typeof n=="number")return Nn(n,n,e);let t=n.trim(),s=Nn(/^\d+$/.test(t)?Number(t):ri(t)?new Date(t).getTime():Number.NaN,n,e);return e==="end"&&ti.test(t)?s+ni-1:s}function ri(n){let e=si.exec(n);if(!e)return!0;let[t,s,r]=e.slice(1).map(Number),o=new Date(0);return o.setUTCFullYear(t,s-1,r),o.getUTCFullYear()===t&&o.getUTCMonth()===s-1&&o.getUTCDate()===r}function Nn(n,e,t){if(!Number.isFinite(n))throw new _t(`Invalid date for the ${t} of the range: ${JSON.stringify(e)}. Use an ISO date such as 2025-01-31.`,400,"INVALID_DATE");return n}var Gt=require("crypto");function he(n){return n.some(e=>e.includes("\0"))?JSON.stringify(n):n.join("\0")}function Kt(n){return typeof n=="string"&&n.trim()!==""}function In(n,e,t){return(0,Gt.createHash)("sha256").update(he([n||"",e||"",t||""])).digest("hex").slice(0,16)}function hn(n){if(typeof n!="string")return n??[];try{return JSON.parse(n)}catch{return n}}function pt(n,e){return"details-"+(0,Gt.createHash)("sha256").update(JSON.stringify([n,e.type,e.subtitle??null,hn(e.facts),hn(e.concepts)])).digest("hex")}function Rn(n){if(!n)return[];try{let e=JSON.parse(n);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function bn(n,e,t,s){n.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let r=new Set([...Rn(t),...Rn(s)]);if(r.size===0)return;let o=n.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of r)o.run(i,e)}function On(n){if(!n)return[];try{let e=JSON.parse(n);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function Yt(n=new Date){return n.toISOString().slice(0,10)}function An(n,e=new Date,t=10){let s=Yt(e);if(n.includes(s))return n;let r=[...n,s];return r.length>t?r.slice(r.length-t):r}function Dn(n){let e=Yt(new Date(n));return{dates:JSON.stringify([e]),lastReinforced:e}}function $e(n,e,t=new Date){let s=n.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!s)return!1;let r=On(s.reinforcement_dates),o=An(r,t);return o===r?!1:(n.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var Ln=require("crypto");var h="claude";function oi(n){return n.trim().toLowerCase().replace(/\s+/g,"-")}function b(n){if(!n)return h;let e=oi(n);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":e==="agy"||e==="antigravity"||e.startsWith("antigravity-")?"antigravity-cli":e:h}function Cn(n){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...n].sort((t,s)=>{let r=e.indexOf(t),o=e.indexOf(s);return r!==-1||o!==-1?r===-1?1:o===-1?-1:r-o:t.localeCompare(s)})}var ii=new Set(["mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","session_start_context","observation_search","observation_context","memory_search","memory_context"]);function ai(n){if(!n.startsWith("mcp__"))return null;let e=n.split("__");if(e.length<3)return null;let t=e[1].toLowerCase();return!t.includes("memindex")&&!t.includes("agent-mem")&&!t.includes("agent_mem")&&!t.includes("mcp-search")&&!t.includes("mcp_search")?null:e.slice(2).join("__")}function Vt(n){if(!n)return!1;if(n.startsWith("memory_")||n==="mem_search"||n==="get_summaries")return!0;let e=ai(n);return e!==null&&ii.has(e)}var di=64*1024;function yn(n,e=di){let t=Buffer.byteLength(n,"utf8");if(t<=e)return n;let s=Buffer.allocUnsafe(e),r=s.write(n,"utf8");return`${s.subarray(0,r).toString("utf8")}\u2026[truncated: ${t} bytes]`}function ci(n,e,t){let s=[n||"",e||"",t||""],r=(0,Ln.createHash)("sha256");return s.some(o=>o.includes("\0"))?r.update(he(s)):r.update(s[0]).update("\0").update(s[1]).update("\0").update(s[2]),r.digest("hex").slice(0,16)}function qt(n){n.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${h}',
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
  `),n.transaction(()=>{let e=n.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'").get(),t=/UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;if(!t.test(e.sql))return;let s=n.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),r=n.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();n.run(e.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(t,"UNIQUE(platform_source, content_session_id, tool_use_id)")),n.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),n.run("DROP TABLE tool_uses"),n.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let o of s)n.run(o.sql);r&&n.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[r.seq])}).immediate(),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)")}function Mn(n){let e=new Set(n.query("PRAGMA table_info(tool_uses)").all().map(t=>t.name));e.has("disposition")||n.run("ALTER TABLE tool_uses ADD COLUMN disposition TEXT"),e.has("disposition_at_epoch")||n.run("ALTER TABLE tool_uses ADD COLUMN disposition_at_epoch INTEGER"),n.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_pending_replay ON tool_uses(disposition, session_db_id) WHERE disposition = 'pending'")}function vn(n,e){let t=e.toolUseIds.filter(i=>typeof i=="string"&&i.length>0);if(t.length===0||e.from.length===0)return 0;let s=e.from.filter(i=>i!==null),r=[...e.from.includes(null)?["disposition IS NULL"]:[],...s.length>0?[`disposition IN (${s.map(()=>"?").join(",")})`]:[]].join(" OR "),o=n.prepare(`
    UPDATE tool_uses
    SET disposition = ?, disposition_at_epoch = ?
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${t.map(()=>"?").join(",")})
      AND (${r})
      AND (disposition IS NULL OR disposition != 'done')
  `).run(e.to,e.atEpoch??Date.now(),e.contentSessionId,b(e.platformSource),...t,...s);return Number(o.changes??0)}function wn(n,e){return n.prepare(`
    SELECT session_db_id, content_session_id, COUNT(*) AS pending_count
    FROM tool_uses
    WHERE disposition = 'pending' AND session_db_id IS NOT NULL
    GROUP BY session_db_id, content_session_id
    ORDER BY MIN(created_at_epoch) ASC, session_db_id ASC
    LIMIT ?
  `).all(Math.max(1,Math.floor(e)))}function Un(n,e,t){return n.prepare(`
    SELECT * FROM tool_uses
    WHERE content_session_id = ? AND disposition = 'pending'
      AND (? IS NULL OR session_db_id = ?)
    ORDER BY created_at_epoch ASC, id ASC
  `).all(e,t??null,t??null)}function Pn(n,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||Vt(e.toolName))return null;let t=e.createdAtEpoch??Date.now(),s=new Date(t).toISOString(),r=ci(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?yn(e.toolInput):null,i=e.toolResponse!=null?yn(e.toolResponse):null,a=n.prepare(`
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
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",b(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,r,s,t)[0];return a?a.id:null}function xn(n,e){let t=e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0);if(t.length===0)return 0;let s=t.map(()=>"?").join(","),r=n.prepare(`
    UPDATE tool_uses
    SET observation_id = COALESCE(observation_id, ?),
        memory_session_id = CASE WHEN observation_id IS NULL
          THEN COALESCE(?, memory_session_id)
          ELSE COALESCE(memory_session_id, ?)
        END
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${s})
      AND (observation_id IS NULL OR observation_id = ?)
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,b(e.platformSource),...t,e.observationId);return Number(r.changes??0)}function kn(n){return n?{clause:`COALESCE(NULLIF(platform_source, ''), '${h}') = ?`,param:b(n)}:null}var li=100;function Xn(n,e,t={}){let s=[],r=[];for(let l of e){if(typeof l=="number"&&Number.isInteger(l)){s.push(l);continue}if(typeof l=="string"&&l.trim().length>0){let u=Number(l);Number.isInteger(u)&&String(u)===l.trim()&&s.push(u),r.push(l.trim())}}if(s.length===0&&r.length===0)return[];let o=[],i=[];s.length>0&&(o.push(`id IN (${s.map(()=>"?").join(",")})`),i.push(...s)),r.length>0&&(o.push(`tool_use_id IN (${r.map(()=>"?").join(",")})`),i.push(...r));let a=[`(${o.join(" OR ")})`];t.project&&(a.push("project COLLATE NOCASE = ?"),i.push(t.project)),t.contentSessionId&&(a.push("content_session_id = ?"),i.push(t.contentSessionId));let d=kn(t.platformSource);d&&(a.push(d.clause),i.push(d.param));let c=t.limit&&t.limit>0?Math.floor(t.limit):li;return n.prepare(`
    SELECT * FROM tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY created_at_epoch DESC
    LIMIT ${c}
  `).all(...i)}function Fn(n,e={}){return Bn(n,e,"*")}function $n(n,e={}){return Bn(n,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function Bn(n,e,t){let s=[],r=[];if(e.project&&(s.push("project COLLATE NOCASE = ?"),r.push(e.project)),e.contentSessionId&&(s.push("content_session_id = ?"),r.push(e.contentSessionId)),e.memorySessionId&&(s.push("memory_session_id = ?"),r.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(s.push("session_db_id = ?"),r.push(e.sessionDbId)),e.toolName){let l=Array.isArray(e.toolName)?e.toolName:[e.toolName];l.length>0&&(s.push(`tool_name IN (${l.map(()=>"?").join(",")})`),r.push(...l))}e.agentId&&(s.push("agent_id = ?"),r.push(e.agentId));let o=kn(e.platformSource);o&&(s.push(o.clause),r.push(o.param)),typeof e.dateStart=="number"&&(s.push("created_at_epoch >= ?"),r.push(e.dateStart)),typeof e.dateEnd=="number"&&(s.push("created_at_epoch <= ?"),r.push(e.dateEnd));let i=s.length>0?`WHERE ${s.join(" AND ")}`:"",a=e.orderBy==="date_asc"?"ASC":"DESC",d=Math.min(Math.max(Math.floor(e.limit??50),1),500),c=Math.max(Math.floor(e.offset??0),0);return n.prepare(`
    SELECT ${t} FROM tool_uses
    ${i}
    ORDER BY created_at_epoch ${a}, id ${a}
    LIMIT ${d} OFFSET ${c}
  `).all(...r)}function Hn(n,e={}){let t=[],s=[];e.project&&(t.push("project COLLATE NOCASE = ?"),s.push(e.project)),e.contentSessionId&&(t.push("content_session_id = ?"),s.push(e.contentSessionId)),e.agentId&&(t.push("agent_id = ?"),s.push(e.agentId)),typeof e.dateStart=="number"&&(t.push("created_at_epoch >= ?"),s.push(e.dateStart)),typeof e.dateEnd=="number"&&(t.push("created_at_epoch <= ?"),s.push(e.dateEnd));let r=t.length>0?`WHERE ${t.join(" AND ")}`:"";return n.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${r}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...s)}function jn(n,e){let t=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),s=new Set(e.map(t)),r=e.at(-1);return n.map(o=>r&&s.has(t(o.project))?{...o,scope_project:r}:o)}function Wn(n){n.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),n.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)")}function Gn(n,e){let t=e.createdAtEpoch??Date.now(),s=n.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(t).toISOString(),t),r=Number(s.lastInsertRowid);return _.debug("DB","Work state entry appended",{id:r,project:e.project,listName:e.listName}),r}function Kn(n,e,t){if(e.length===0)return[];let s=e.map(()=>"?").join(", "),r=t===void 0?"":" AND list_name = ?",o=n.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${s})${r}
    ORDER BY id
  `);try{return o.all(...e,...t===void 0?[]:[t]).map(a=>({...a,fields:JSON.parse(a.fields)}))}finally{o.finalize()}}function Yn(n){n.run(`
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
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`)}function Vn(n,e,t,s){let r=!!n.prepare(`
    SELECT 1 FROM deleted_sessions
    WHERE (content_session_id = ? AND (? IS NULL OR platform_source = ?))
      OR (memory_session_id IS NOT NULL AND memory_session_id = ?)
    LIMIT 1
  `).get(e,t===null?null:b(t),b(t),s??null);return r&&_.debug("DB","Kept a deleted session deleted",{contentSessionId:e,memorySessionId:s??void 0}),r}var Qn=require("fs");var H=require("fs"),Be=ht(require("path"),1);var zt=require("child_process");var ui=5e3;function qn(n){return n.error?.name==="ETIMEDOUT"}function Jt(n,e,t=ui,s=!1){let r=`git -C ${n} ${e.join(" ")}`,o=Date.now();return new Promise(i=>{let a=!1,d=!1,c="",l="",u=m=>{if(a)return;a=!0,clearTimeout(p);let g=Date.now()-o;g>1e3&&_.debug("GIT",`Slow git operation: ${r} took ${g}ms`),i(m)},E=(0,zt.spawn)("git",["-C",n,...e],{stdio:["ignore","pipe","pipe"],windowsHide:!0}),p=setTimeout(()=>{d=!0,E.kill("SIGTERM"),E.stdout?.destroy(),E.stderr?.destroy();let m=Object.assign(new Error(`git timed out after ${t}ms`),{name:"ETIMEDOUT"});_.warn("GIT",`Git operation failed: ${r}`,{error:m.message,timedOut:!0}),u({status:null,stdout:"",error:m})},t);E.stdout?.setEncoding("utf8"),E.stderr?.setEncoding("utf8"),E.stdout?.on("data",m=>{c+=m}),E.stderr?.on("data",m=>{l+=m}),E.once("error",m=>{_.warn("GIT",`Git operation failed: ${r}`,{error:m.message,timedOut:!1}),u({status:null,stdout:"",error:m})}),E.once("close",(m,g)=>{if(!d){if(m!==0){_.debug("GIT",`Git returned non-zero exit code ${m??g}: ${r}`,{stderr:l.trim()}),u({status:m,stdout:"",error:void 0});return}u({status:m,stdout:s?c.replace(/\n$/,""):c.trim(),error:void 0})}})}).catch(i=>({status:null,stdout:"",error:i instanceof Error?i:new Error(String(i))}))}var Ei=1e3,_i=64;function pi(n){let e=Be.default.resolve(n);for(let t=0;t<_i;t++){let s=Be.default.join(e,".git");if((0,H.existsSync)(s)){try{if((0,H.statSync)(s).isDirectory())return s;let o=(0,H.readFileSync)(s,"utf8").match(/^gitdir:\s*(.+)$/m);if(o)return Be.default.resolve(e,o[1].trim())}catch{return null}return null}let r=Be.default.dirname(e);if(r===e)return null;e=r}return null}var mi=/^checkout: moving from (.+) to (.+)$/,fi=/^[0-9a-f]{7,64}$/;function zn(n){return fi.test(n)?null:n}var Ti=/@\{(\d+)\}/;function gi(n){let e=[];for(let t of n.split(`
`).reverse()){let s=t.indexOf("|");if(s===-1)continue;let r=Ti.exec(t.slice(0,s)),o=mi.exec(t.slice(s+1).trim());!r||!o||e.push({atEpochSeconds:Number.parseInt(r[1],10),fromBranch:zn(o[1]),toBranch:zn(o[2])})}return e.sort((t,s)=>t.atEpochSeconds-s.atEpochSeconds)}var Qt=null;function Si(){return Qt??=Jt(process.cwd(),["--version"],Ei*3).then(n=>(n.error&&qn(n)&&(Qt=null),n.status===0&&!n.error)),Qt}async function Jn(n){if(!pi(n)||!await Si())return null;let e=await Jt(n,["reflog","show","HEAD","--date=unix","--pretty=format:%gd|%gs"],15e3);return e.status!==0||e.error?null:gi(e.stdout)}function Zn(n){n.query("PRAGMA table_info(observations)").all().some(t=>t.name==="branch")||n.run("ALTER TABLE observations ADD COLUMN branch TEXT"),n.run("CREATE INDEX IF NOT EXISTS idx_observations_project_branch ON observations(project COLLATE NOCASE, branch, created_at_epoch DESC)")}function er(n){n.run(`
    CREATE TABLE IF NOT EXISTS memory_pins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      observation_id INTEGER NOT NULL,
      branch TEXT,
      why TEXT,
      created_at_epoch INTEGER NOT NULL
    )
  `),n.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_memory_pins_scope ON memory_pins(project COLLATE NOCASE, observation_id, COALESCE(branch, ''))"),n.run("CREATE INDEX IF NOT EXISTS idx_memory_pins_observation ON memory_pins(observation_id)");let e=n.query("PRAGMA table_info(memory_pins)").all();for(let[t,s]of[["repo_id","ALTER TABLE memory_pins ADD COLUMN repo_id TEXT"],["promoted","ALTER TABLE memory_pins ADD COLUMN promoted INTEGER NOT NULL DEFAULT 0"],["orphaned","ALTER TABLE memory_pins ADD COLUMN orphaned INTEGER NOT NULL DEFAULT 0"],["keep_on_branch","ALTER TABLE memory_pins ADD COLUMN keep_on_branch INTEGER NOT NULL DEFAULT 0"]])e.some(r=>r.name===t)||n.run(s);n.run(`
    CREATE TABLE IF NOT EXISTS branch_backfill_checkouts (
      project TEXT NOT NULL COLLATE NOCASE,
      cwd TEXT NOT NULL,
      completed_at_epoch INTEGER NOT NULL,
      tagged INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project, cwd)
    )
  `),Ni(n)}function Ni(n){n.run("CREATE TABLE IF NOT EXISTS pin_generation (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL)"),n.run("INSERT OR IGNORE INTO pin_generation (id, n) VALUES (1, 0)");for(let e of["INSERT","UPDATE","DELETE"])n.run(`CREATE TRIGGER IF NOT EXISTS memory_pins_generation_${e.toLowerCase()} AFTER ${e} ON memory_pins BEGIN UPDATE pin_generation SET n = n + 1 WHERE id = 1; END`)}var gc={readReflog:Jn,directoryExists:Qn.existsSync,now:Date.now};var ir=require("crypto");var tr=!1;function Ie(n,...e){return typeof n.iterate=="function"?n.iterate(...e):(tr||(tr=!0,_.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),n.all(...e))}function Zt(n,e,t,s){try{let r=Number(s.limit);if(!Number.isInteger(r)||r<0)throw new Error("Page limit must be a non-negative integer");let o=Number(s.offset??0);if(!Number.isInteger(o))throw new Error("Page offset must be an integer");let i=[];if(r===0)return i;let a=Math.max(0,o);for(let d of Ie(n,...e))if(t(d)){if(a>0){a--;continue}if(i.push(d),i.length===r)break}return i}finally{n.finalize()}}function es(n){let e=(n??"").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(e)?e:""}function mt(n){let e=es(n);if(!e)return"";let t=(n??"").normalize("NFC").toLowerCase(),s=[],r=0,o=0,i=a=>es(a).split(" ").filter(Boolean).length;for(let a of t.matchAll(/[$_][\p{L}\p{N}\p{M}_]+|[\p{L}\p{N}\p{M}]+(?:[._/:\\#-]+[\p{L}\p{N}\p{M}]+)+|[\p{L}\p{N}\p{M}]+(?:\+\+|#)/gu))o+=i(t.slice(r,a.index)),s.push([o,a[0]]),o+=i(a[0]),r=a.index+a[0].length;return s.length?JSON.stringify([e,s]):e}function ft(n,e){let t=mt(n);if(!t||t!==mt(e))return!1;let s=r=>{let o=(r??"").normalize("NFC").toLowerCase(),i=[],a=l=>es(l).split(" ").filter(Boolean).length,d=0,c=0;for(let l of o.matchAll(/[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)){c+=a(o.slice(d,l.index));let u=c;c+=a(l[0]),d=l.index+l[0].length;let E=/^(?:\.+)$|[/\\]\.+$/u.test(l[0])?l[0]:l[0].replace(/\.+$/u,"");(/^\.+$/u.test(E)||/[/\\]/.test(E)||/[\p{L}\p{N}]/u.test(E)&&(/[._@#=<>+~]/.test(E)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(E)||/^[a-z]:$/u.test(E)))&&i.push([u,E])}return i};return JSON.stringify(s(n))===JSON.stringify(s(e))}function se(n){return(n??"").toLowerCase().trim().split(/\s+/).filter(Boolean)}function ts(n,e){return Math.log(1+e/(n+.5))}function sr(n,e){return t=>ts(n(t),e)}function nr(n,e){let t=new Map;for(let s of new Set(n))t.set(s,e(s));return t}function rr(n,e,t){let s=nr(n,t),r=nr(e,t),o=0,i=0,a=0;for(let[d,c]of s){i+=c*c;let l=r.get(d);l!==void 0&&(o+=c*l)}for(let[,d]of r)a+=d*d;return i===0||a===0?0:o/Math.sqrt(i*a)}function or(n,e,t,s){let r=new Set(n),o=new Set(e);for(let i of r)if(!o.has(i)&&t(i)>s)return!0;for(let i of o)if(!r.has(i)&&t(i)>s)return!0;return!1}function ss(n,e,t,s){if(ft(n,e))return{tier:"exact",method:"exact",score:1};let r=se(n),o=se(e),i=s.minSharedTokens??2,a=new Set(o),d=0;for(let l of new Set(r))a.has(l)&&d++;if(d<i)return{tier:"none",method:"none",score:0};let c=rr(r,o,t);return c>=s.cosineThreshold&&!or(r,o,t,s.vetoThetaIdf)?{tier:"candidate",method:"idf_cosine",score:c}:{tier:"none",method:"none",score:c}}function Re(n,e){return!!n&&!!e}function He(n,e,t,s=!1){let r=mt(t);if(r==="")return null;let o=b(e),i=s?"subagent":"main";return(0,ir.createHash)("sha256").update(he([n,o,i,r])).digest("hex").slice(0,32)}function ar(n,e,t,s){if(t===null)return null;let r=n.prepare("SELECT id, occurrence_count, created_at_epoch, title FROM observations WHERE project = ? AND title_norm_key = ? ORDER BY created_at_epoch ASC, id ASC");try{for(let o of Ie(r,e,t)){let i=o;if(s===void 0||ft(s,i.title))return i}return null}finally{r.finalize()}}function dr(n,e,t){let s=[...new Set(se(t))],r=n.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of s)r.run(e,o);n.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function cr(n,e){return ts(n+1,e)}function lr(n,e){return n.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function ur(n,e,t){let s=lr(n,e),r=t===void 0?n.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):n.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(t)])),o=new Map(r.map(i=>[i.token,i.df]));return{idfFn:sr(i=>o.get(i)??0,s),docCount:s}}function Er(n){return n.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function _r(n,e,t){return lr(n,e)>=t}function hi(n,e,t=Number.POSITIVE_INFINITY){return n.transaction(()=>{let s=n.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(s>t)return _.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${s} rows exceeds cap ${t} (MEMINDEX_DEDUP_MAX_BACKFILL_ROWS)`),0;let r=n.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=n.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=n.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let d of r){o.run(He(e,d.platform_source,d.title,Re(d.agent_id,d.agent_type)),d.id);for(let c of new Set(se(d.title)))a.set(c,(a.get(c)??0)+1)}n.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[d,c]of a)i.run(e,d,c);return n.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,r.length,r.length),r.length}).immediate()}function Ii(n,e,t){let s=Math.trunc(t.maxBackfillRows),r=Number.isSafeInteger(s)&&s<Number.MAX_SAFE_INTEGER?Math.max(0,s)+1:-1,o=n.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,r);if(o.length<2)return 0;if(o.length>t.maxBackfillRows)return _.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${t.maxBackfillRows} rows`),0;let{idfFn:i,docCount:a}=ur(n,e),d={cosineThreshold:t.cosineThreshold,vetoThetaIdf:cr(t.idfVetoDf,a),minSharedTokens:t.minSharedTokens},c=o.map(T=>new Set(se(T.title))),l=new Map;for(let T of c)for(let S of T)l.set(S,(l.get(S)??0)+1);let u=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),E=new Map;c.forEach((T,S)=>{for(let f of T){let N=l.get(f);if(N<2||N>u)continue;let I=E.get(f);I||(I=[],E.set(f,I)),I.push(S)}});let p=Er(n),m=new Date().toISOString(),g=Date.now(),L=0,O=new Map;for(let T=0;T<o.length;T++){O.clear();for(let S of c[T]){let f=E.get(S);if(f)for(let N of f)N>T&&O.set(N,(O.get(N)??0)+1)}for(let[S,f]of O){if(f<t.minSharedTokens)continue;let N=ss(o[T].title,o[S].title,i,d);N.tier==="candidate"&&(L+=p.run(o[S].id,o[T].id,e,N.method,N.score,"pending",m,g).changes)}}return L}function pr(n,e){return n.prepare("SELECT DISTINCT project FROM observations").all().map(s=>s.project).map(s=>{let r=hi(n,s,e.maxBackfillRows),o=Ii(n,s,e);return{project:s,docs:r,candidates:o}})}function mr(n,e,t,s,r){if(!s)return 0;let o=n.prepare("SELECT id, title FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL ORDER BY created_at_epoch DESC, id DESC LIMIT ?").all(e,t,r.maxScan);if(o.length===0)return 0;let i=new Set(se(s));for(let m of o)for(let g of se(m.title))i.add(g);let{idfFn:a,docCount:d}=ur(n,e,i),c={cosineThreshold:r.cosineThreshold,vetoThetaIdf:cr(r.idfVetoDf,d),minSharedTokens:r.minSharedTokens};o.length===r.maxScan&&_.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${r.maxScan} for project ${e}; older rows covered by dedup-scan`);let l=Er(n),u=new Date().toISOString(),E=Date.now(),p=0;for(let m of o){let g=ss(s,m.title,a,c);g.tier==="candidate"&&(p+=l.run(t,m.id,e,g.method,g.score,"pending",u,E).changes)}return p}function fr(n,e,t,s,r){let o=Date.now()-s,i=r!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",a=r??e;return n.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${h}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${i}
      AND up.prompt_text = ?
      AND up.created_at_epoch >= ?
    ORDER BY up.created_at_epoch DESC
    LIMIT 1
  `).get(a,t,o)??void 0}var Nr=["private","memindex-context","agent-mem-context","system_instruction","system-instruction","persisted-output","system-reminder"],Ri=new Set(Nr),Tr=/<([A-Za-z_][A-Za-z0-9_-]*)/y,gr=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;function bi(n){let e=Object.fromEntries(Nr.map(l=>[l,0])),t=n.length,s=new Int32Array(t+1);s[t]=t;for(let l=t-1;l>=0;l--)s[l]=n.charCodeAt(l)===62?l:s[l+1];let r=new Map,o=[],i=0,a=0;for(;a<t;){if(n.charCodeAt(a)!==60){a+=1;continue}gr.lastIndex=a;let l=gr.exec(n);if(l){let E=l[1],p=r.get(E),m=p&&p.head<p.items.length?p.items[p.head]:void 0;m&&a>=m.attrEnd&&(p.head+=1,o.push([m.start,a+l[0].length]),e[E]+=1,i+=1),a+=l[0].length;continue}Tr.lastIndex=a;let u=Tr.exec(n);if(u&&Ri.has(u[1])){let E=u[1],p=a+u[0].length,m={start:a,attrEnd:s[p]},g=r.get(E);g?g.items.push(m):r.set(E,{items:[m],head:0}),a=p;continue}a+=1}o.sort((l,u)=>l[0]-u[0]);let d="",c=0;for(let[l,u]of o)l>c&&(d+=n.slice(c,l)),u>c&&(c=u);return d+=n.slice(c),{text:d,counts:e,total:i}}var Sr=100;function Oi(n){let{text:e,counts:t,total:s}=bi(n);return s>Sr&&_.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:s,maxAllowed:Sr,contentLength:n.length}),{stripped:it(e.trim(),Dt()).redacted,counts:t}}function Tt(n){return Oi(n).stripped}var Ai=["task-notification"],Wc=new RegExp(`^\\s*<(${Ai.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),Gc=256*1024;var ns=4e3,rs="[media prompt]";function je(n){let e=Tt(n).trim();return e.length<=ns?e:(_.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:ns}),`${e.slice(0,ns-1)}\u2026`)}var ds=require("bun:sqlite");function le(n){return n.replace(/\\/g,"/").replace(/\/+/g,"/").replace(/\/+$/,"").replace(/^\.\//,"")}function os(n,e){let t=le(n),s=le(e);if(t.startsWith(s+"/"))return!t.slice(s.length+1).includes("/");let r=s.split("/"),o=t.split("/");if(o.length<2)return s===""||s===".";let i=o.slice(0,-1).join("/"),a=o[o.length-1],d=/^([A-Za-z]:)?\//;if(!d.test(s)&&d.test(t)&&s!==""&&i.endsWith("/"+s))return a!=="";if(s.endsWith("/"+i)||s===i)return!a.includes("/");for(let c=0;c<r.length;c++)if(r.slice(c).join("/")===i)return!0;return!1}var is="\\p{Script=Han}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",as="unicode61",hr=["observations_ai","observations_ad","observations_au"],Ir=["session_summaries_ai","session_summaries_ad","session_summaries_au"],We=`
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
`,Ge=`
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
`,Rr=class n{db;constructor(e=et,t={}){e instanceof ds.Database?this.db=e:(tt(v),this.db=new ds.Database(e)),Ne(this.db,K),t.readOnly||lt(this.db),this._fts5Available=this.isFts5Available(),t.readOnly||this.ensureFTSTables()}_fts5Available;ensureFTSTables(){let e=this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all(),t=e.some(o=>o.name==="observations_fts"),s=e.some(o=>o.name==="session_summaries_fts");if(t&&s&&this.hasAllFtsTriggers(hr)&&this.hasAllFtsTriggers(Ir))return;if(!this.isFts5Available()){_.warn("DB","FTS5 not available on this platform \u2014 skipping FTS table creation (search uses ChromaDB)");return}let r=t&&s;_.info("DB",r?"Converging FTS5 indexes and recreating missing sync triggers":"Creating FTS5 tables");try{this.db.transaction(()=>{pn(this.db,K,ct);let o=this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all(),i=!o.some(l=>l.name==="observations_fts"),a=!o.some(l=>l.name==="session_summaries_fts"),d=!i&&!this.hasAllFtsTriggers(hr),c=!a&&!this.hasAllFtsTriggers(Ir);this.createFTSTablesAndTriggers(i,a),d&&(this.rebuildFtsIndex("observations_fts"),this.db.run(We)),c&&(this.rebuildFtsIndex("session_summaries_fts"),this.db.run(Ge))}).immediate(),_.info("DB",r?"FTS5 indexes converged and sync triggers recreated":"FTS5 tables created successfully")}catch(o){if(o instanceof ke)throw o;this._fts5Available=!1,_.warn("DB","FTS5 table creation failed \u2014 search will use ChromaDB and LIKE queries",{},o instanceof Error?o:void 0)}}hasAllFtsTriggers(e){let t=e.map(()=>"?").join(", ");return this.db.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND name IN (${t})`).all(...e).length===e.length}rebuildFtsIndex(e){this.db.run(`INSERT INTO ${e}(${e}) VALUES('rebuild')`)}isFts5Available(){try{return this.db.run("CREATE VIRTUAL TABLE temp._fts5_probe USING fts5(test_column)"),this.db.run("DROP TABLE temp._fts5_probe"),!0}catch(e){return _.debug("DB","FTS5 probe failed \u2014 FTS5 unavailable on this platform",void 0,e instanceof Error?e:new Error(String(e))),!1}}canReadFtsIndex(e){try{return this.db.prepare(`SELECT rowid FROM ${e} WHERE ${e} MATCH ? LIMIT 0`).all('"fts_read_probe"'),!0}catch{return!1}}createFTSTablesAndTriggers(e,t){e&&(this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
          title,
          subtitle,
          narrative,
          text,
          facts,
          concepts,
          content='observations',
          content_rowid='id',
          tokenize='${as}'
        );
      `),this.db.run(`
        INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
        SELECT id, title, subtitle, narrative, text, facts, concepts
        FROM observations;
      `),this.db.run(We)),t&&(this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS session_summaries_fts USING fts5(
          request,
          investigated,
          learned,
          completed,
          next_steps,
          notes,
          content='session_summaries',
          content_rowid='id',
          tokenize='${as}'
        );
      `),this.db.run(`
        INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
        SELECT id, request, investigated, learned, completed, next_steps, notes
        FROM session_summaries;
      `),this.db.run(Ge))}buildFilterClause(e,t,s="o"){let r=[],o=Y(e);if(o.length>0){let i=V(s,o,{includeMerged:!0});r.push(i.sql),t.push(...i.params)}if(e.platformSource&&(r.push(`COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = ${s}.memory_session_id), ''), '${h}') = ?`),t.push(b(e.platformSource))),e.type)if(Array.isArray(e.type)){let i=e.type.map(()=>"?").join(",");r.push(`${s}.type IN (${i})`),t.push(...e.type)}else r.push(`${s}.type = ?`),t.push(e.type);if(e.dateRange){let{start:i,end:a}=e.dateRange;i!=null&&i!==""&&(r.push(`${s}.created_at_epoch >= ?`),t.push(q(i,"start"))),a!=null&&a!==""&&(r.push(`${s}.created_at_epoch <= ?`),t.push(q(a,"end")))}if(e.concepts){let i=Array.isArray(e.concepts)?e.concepts:[e.concepts],a=`${s}.concepts`,d=`CASE WHEN json_valid(${a}) THEN CASE
        WHEN json_type(${a}) = 'array' THEN ${a}
        WHEN json_type(${a}) = 'text' THEN json_array(json_extract(${a}, '$'))
        ELSE json_array(${a}) END ELSE json_array(${a}) END`,c=i.map(()=>`EXISTS (SELECT 1 FROM json_each(${d}) WHERE type = 'text' AND value = ?)`);c.length>0&&(r.push(`(${c.join(" OR ")})`),t.push(...i))}if(e.files){let i=Array.isArray(e.files)?e.files:[e.files],a=s==="s"?"files_edited":"files_modified",d=i.map(()=>`(
          EXISTS (SELECT 1 FROM json_each(${n.fileArrayJson(`${s}.files_read`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
          OR EXISTS (SELECT 1 FROM json_each(${n.fileArrayJson(`${s}.${a}`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
        )`);d.length>0&&(r.push(`(${d.join(" OR ")})`),i.forEach(c=>{let l=c.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");t.push(`%${l}%`,`%${l}%`)}))}return r.length>0?r.join(" AND "):""}static UNSEGMENTED_SCRIPT=new RegExp(`[${is}]`,"u");static UNSEGMENTED_RUN=new RegExp(`[${is}]+|[^\\s${is}]+`,"gu");static MAX_SUBSTRING_TERMS=500;static buildSubstringClause(e,t){let s=new Set;for(let a of e.matchAll(n.UNSEGMENTED_RUN))if(s.add(a[0]),s.size>=n.MAX_SUBSTRING_TERMS)break;let r=[...s];r.length===0&&r.push(e);let o=[];return{clause:`(${r.map(a=>{let d=`%${a.replace(/[\\%_]/g,"\\$&")}%`;for(let c=0;c<t.length;c+=1)o.push(d);return`(${t.map(c=>`${c} LIKE ? ESCAPE '\\'`).join(" OR ")})`}).join(" AND ")})`,params:o}}static MIN_ANY_TERM_TOKENS=3;static buildFTSMatchQuery(e){let t=(e.match(/\S+/g)??[]).filter(s=>/[\p{L}\p{N}]/u.test(s));return t.length===0?`"${e.replace(/"/g,'""')}"`:t.map(s=>`"${s.replace(/"/g,'""')}"`).join(" AND ")}vocabLookups=new Map;buildFTSAnyTermQuery(e,t){let s=(e.match(/\S+/g)??[]).filter(c=>/[\p{L}\p{N}]/u.test(c));if(s.length<n.MIN_ANY_TERM_TOKENS)return null;let r=new Set,o=s.filter(c=>{let l=c.toLowerCase();return r.has(l)?!1:(r.add(l),!0)}),i=this.termDocFrequency(t),a=[...e].length,d;if(!i)d=o.slice(0,40);else if(a<600){let c=a<200?40:60,l=Math.max(i.total*.3,2),u=o.map(m=>{let g=m.match(/[\p{L}\p{N}]+/gu)??[];return{token:m,rows:g.length?Math.min(...g.map(L=>i.rows(L.toLowerCase().normalize("NFD").replace(new RegExp("\\p{Mn}","gu"),"")))):0}}),E=u.filter(m=>m.rows<l);E.length>c&&E.sort((m,g)=>m.rows-g.rows);let p=E.slice(0,c);if(d=p.map(m=>m.token),!p.some(m=>m.rows>0)){let m=0;for(let{token:g,rows:L}of u.filter(O=>O.rows>=l).sort((O,T)=>O.rows-T.rows)){if(d.length===c)break;let O=/[^\x00-\x7F]/.test(g)?i.total:L;m+O>1024||(d.push(g),m+=O)}}}else{let c=Math.max(i.total*.02,2),l=this.indexedQueryWords(e);if(d=l===null?o.slice(0,40):[],l!==null){let u=new Set(l.filter(E=>[...E].length>=3));for(let E of u){let p=i.rows(E);if(p>0&&p<c&&(d.push(E),d.length===40))break}}}return d.length===0?null:d.map(c=>`"${c.replace(/"/g,'""')}"`).join(" OR ")}termDocFrequency(e){if(!this.vocabLookups.has(e)){let s=null;try{this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.${e}_vocab USING fts5vocab(main, '${e}', 'row')`),s=this.db.prepare(`SELECT doc FROM temp.${e}_vocab WHERE term = ?`)}catch(r){_.debug("DB","FTS vocabulary unavailable; capping fallback terms without frequencies",{ftsTable:e},r instanceof Error?r:void 0)}this.vocabLookups.set(e,s)}let t=this.vocabLookups.get(e);if(!t)return null;try{let s=e==="observations_fts"?"observations":"session_summaries",r=this.db.prepare(`SELECT count(*) AS n FROM ${s}`).get().n,o=new Map;return{total:r,rows:i=>{let a=o.get(i);return a===void 0&&(a=t.get(i)?.doc??0,o.set(i,a)),a}}}catch(s){return _.debug("DB","FTS vocabulary lookup failed; capping fallback terms without frequencies",{ftsTable:e},s instanceof Error?s:void 0),this.vocabLookups.set(e,null),null}}queryWordReader;indexedQueryWords(e){try{this.queryWordReader===void 0&&(this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words
          USING fts5(text, content='', tokenize='${as}')`),this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words_vocab
          USING fts5vocab(temp, '_any_term_words', 'instance')`),this.queryWordReader={clear:this.db.prepare("INSERT INTO temp._any_term_words(_any_term_words) VALUES ('delete-all')"),insert:this.db.prepare("INSERT INTO temp._any_term_words(rowid, text) VALUES (1, ?)"),read:this.db.prepare("SELECT term FROM temp._any_term_words_vocab ORDER BY offset")});let t=this.queryWordReader;return t?this.db.transaction(()=>{t.insert.run(e);let s=t.read.all().map(r=>r.term);return t.clear.run(),s})():null}catch(t){return this.queryWordReader=null,_.debug("DB","FTS5 query tokenizer unavailable; any-term queries are capped without frequencies",{},t instanceof Error?t:void 0),null}}buildOrderClause(e="relevance",t=!0,s="observations_fts"){switch(e){case"relevance":return t?`ORDER BY ${s}.rank ASC`:"ORDER BY o.created_at_epoch DESC";case"date_desc":return"ORDER BY o.created_at_epoch DESC, o.id DESC";case"date_asc":return"ORDER BY o.created_at_epoch ASC, o.id ASC";default:return"ORDER BY o.created_at_epoch DESC"}}searchObservationsBySubstring(e,t,s,r,o){let i=n.buildSubstringClause(e,["o.title","o.subtitle","o.narrative","o.text","o.facts","o.concepts"]),a=[],d=this.buildFilterClause(t,a,"o"),c=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${i.clause}
      ${d?"AND "+d:""}
      ${this.buildOrderClause(s,!1)}
      LIMIT ? OFFSET ?
    `;return this.db.prepare(c).all(...i.params,...a,r,o)}searchSessionsBySubstring(e,t,s,r,o){let i=n.buildSubstringClause(e,["s.request","s.investigated","s.learned","s.completed","s.next_steps","s.notes"]),a={...t};delete a.type;let d=[],c=this.buildFilterClause(a,d,"s"),l=s==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":"ORDER BY s.created_at_epoch DESC, s.id DESC",u=`
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${i.clause}
      ${c?"AND "+c:""}
      ${l}
      LIMIT ? OFFSET ?
    `;return this.db.prepare(u).all(...i.params,...d,r,o)}searchObservations(e,t={}){let s=[],{limit:r=50,offset:o=0,orderBy:i="relevance",...a}=t;if(!e){let d=this.buildFilterClause(a,s,"o");if(!d)return[];let c=this.buildOrderClause(i,!1),l=`
        SELECT o.*, o.discovery_tokens
        FROM observations o
        WHERE ${d}
        ${c}
        LIMIT ? OFFSET ?
      `;return s.push(r,o),this.db.prepare(l).all(...s)}if(n.UNSEGMENTED_SCRIPT.test(e))return this.searchObservationsBySubstring(e,a,i,r,o);if(this._fts5Available||this.canReadFtsIndex("observations_fts")){let d=this.buildFilterClause(a,s,"o"),c=this.buildOrderClause(i,!0,"observations_fts"),l=`
        SELECT o.*, o.discovery_tokens
        FROM observations o
        JOIN observations_fts ON observations_fts.rowid = o.id
        WHERE observations_fts MATCH ?
        ${d?"AND "+d:""}
        ${c}
        LIMIT ? OFFSET ?
      `;s.unshift(n.buildFTSMatchQuery(e));let u;try{u=this.db.prepare(l).all(...s,r,o)}catch(p){throw _.warn("DB","FTS5 observation search failed",{},p instanceof Error?p:void 0),p}if(u.length>0||o>0&&this.db.prepare(l).all(...s,1,0).length>0)return u;let E=this.searchObservationsBySubstring(e,a,i,r,o);return E.length>0||o>0&&this.searchObservationsBySubstring(e,a,i,1,0).length>0?E:this.searchFtsAnyTerm(l,e,s,r,o,"observations_fts")??E}return this.searchObservationsBySubstring(e,a,i,r,o)}searchSessions(e,t={}){let s=[],{limit:r=50,offset:o=0,orderBy:i="relevance",...a}=t;if(!e){let d={...a};delete d.type;let c=this.buildFilterClause(d,s,"s");if(!c)return[];let u=`
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        WHERE ${c}
        ${i==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":"ORDER BY s.created_at_epoch DESC, s.id DESC"}
        LIMIT ? OFFSET ?
      `;return s.push(r,o),this.db.prepare(u).all(...s)}if(n.UNSEGMENTED_SCRIPT.test(e))return this.searchSessionsBySubstring(e,a,i,r,o);if(this._fts5Available||this.canReadFtsIndex("session_summaries_fts")){let d={...a};delete d.type;let c=this.buildFilterClause(d,s,"s"),l=i==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":i==="date_desc"?"ORDER BY s.created_at_epoch DESC, s.id DESC":"ORDER BY session_summaries_fts.rank ASC",u=`
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        JOIN session_summaries_fts ON session_summaries_fts.rowid = s.id
        WHERE session_summaries_fts MATCH ?
        ${c?"AND "+c:""}
        ${l}
        LIMIT ? OFFSET ?
      `;s.unshift(n.buildFTSMatchQuery(e));let E;try{E=this.db.prepare(u).all(...s,r,o)}catch(m){throw _.warn("DB","FTS5 session search failed",{},m instanceof Error?m:void 0),m}if(E.length>0||o>0&&this.db.prepare(u).all(...s,1,0).length>0)return E;let p=this.searchSessionsBySubstring(e,a,i,r,o);return p.length>0||o>0&&this.searchSessionsBySubstring(e,a,i,1,0).length>0?p:this.searchFtsAnyTerm(u,e,s,r,o,"session_summaries_fts")??p}return this.searchSessionsBySubstring(e,a,i,r,o)}searchFtsAnyTerm(e,t,s,r,o,i){let a=this.buildFTSAnyTermQuery(t,i);if(!a)return null;let d=[a,...s.slice(1)],c=this.db.prepare(e).all(...d,r,o);return c.length>0||o>0&&this.db.prepare(e).all(...d,1,0).length>0?c:null}findByConcept(e,t={}){let s=[],{limit:r=50,offset:o=0,orderBy:i="date_desc",...a}=t,d={...a,concepts:e},c=this.buildFilterClause(d,s,"o"),l=this.buildOrderClause(i,!1),u=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${c}
      ${l}
      LIMIT ? OFFSET ?
    `;return s.push(r,o),this.db.prepare(u).all(...s)}hasDirectChildFile(e,t){let s=r=>{if(!r)return!1;try{let o=JSON.parse(r);if(Array.isArray(o))return o.some(i=>typeof i=="string"&&os(i,t))}catch(o){_.debug("DB",`Failed to parse files JSON for observation ${e.id}`,void 0,o instanceof Error?o:void 0)}return!1};return s(e.files_modified)||s(e.files_read)}hasDirectChildFileSession(e,t){let s=r=>{if(!r)return!1;try{let o=JSON.parse(r);if(Array.isArray(o))return o.some(i=>typeof i=="string"&&os(i,t))}catch(o){_.debug("DB",`Failed to parse files JSON for session summary ${e.id}`,void 0,o instanceof Error?o:void 0)}return!1};return s(e.files_read)||s(e.files_edited)}static filePathPatterns(e,t){if(t&&le(e)===".")return["%"];let s=d=>d.replace(/[\\%_]/g,"\\$&"),r=[e,le(e),le(e).replaceAll("/","\\")],o=[...new Set(r)].map(d=>`%${s(d)}%`);if(!t||!/^([A-Za-z]:)?[\\/]/.test(e))return o;let i=le(e).split("/").filter(d=>d.length>0),a=/^[A-Za-z]:$/.test(i[0]??"")?1:0;for(let d=a;d<i.length;d+=1){let c=i.slice(d);for(let l of["/","\\"]){let u=c.join(l)+l;o.push(`${s(u)}%`,`${s("."+l+u)}%`)}}return o}static fileArrayJson(e){return`CASE WHEN json_valid(${e}) THEN CASE WHEN json_type(${e}) = 'array' THEN ${e} ELSE '[]' END ELSE '[]' END`}static jsonArrayLikeClause(e,t){let s=Array.from({length:t},()=>"type = 'text' AND value LIKE ? ESCAPE '\\'").join(" OR ");return`(${e.map(r=>`EXISTS (SELECT 1 FROM json_each(${n.fileArrayJson(r)}) WHERE ${s})`).join(" OR ")})`}findByFile(e,t={}){let s=[],{limit:r=50,offset:o=0,orderBy:i="date_desc",isFolder:a=!1,...d}=t;delete d.files;let c=a?"":"LIMIT ? OFFSET ?",l=n.filePathPatterns(e,a),u=this.buildFilterClause(d,s,"o");s.push(...l,...l);let E=[u,n.jsonArrayLikeClause(["o.files_read","o.files_modified"],l.length)].filter(Boolean).join(" AND "),p=`${this.buildOrderClause(i,!1)}, o.id ${i==="date_asc"?"ASC":"DESC"}`,m=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${E}
      ${p}
      ${c}
    `;a||s.push(r,o);let g=this.db.prepare(m),L=a?Zt(g,s,R=>this.hasDirectChildFile(R,e),{limit:r,offset:o}):g.all(...s),O=[],T={...d};delete T.type;let S=[],f=Y(T);if(f.length>0){let R=V("s",f,{includeMerged:!0});S.push(R.sql),O.push(...R.params)}if(T.platformSource&&(S.push(`COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = s.memory_session_id), ''), '${h}') = ?`),O.push(b(T.platformSource))),T.dateRange){let{start:R,end:x}=T.dateRange;R!=null&&R!==""&&(S.push("s.created_at_epoch >= ?"),O.push(q(R,"start"))),x!=null&&x!==""&&(S.push("s.created_at_epoch <= ?"),O.push(q(x,"end")))}S.push(n.jsonArrayLikeClause(["s.files_read","s.files_edited"],l.length)),O.push(...l,...l);let N=`
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${S.join(" AND ")}
      ORDER BY s.created_at_epoch ${i==="date_asc"?"ASC":"DESC"}
      ${c}
    `;a||O.push(r,o);let I=this.db.prepare(N),A=a?Zt(I,O,R=>this.hasDirectChildFileSession(R,e),{limit:r,offset:o}):I.all(...O);return{observations:L,sessions:A}}findByType(e,t={}){let s=[],{limit:r=50,offset:o=0,orderBy:i="date_desc",...a}=t,d={...a,type:e},c=this.buildFilterClause(d,s,"o"),l=this.buildOrderClause(i,!1),u=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${c}
      ${l}
      LIMIT ? OFFSET ?
    `;return s.push(r,o),this.db.prepare(u).all(...s)}searchUserPrompts(e,t={}){let s=[],{limit:r=20,offset:o=0,orderBy:i="relevance",...a}=t,d=[],c=Y(a);if(c.length>0){let S=V("s",c,{includeMerged:!1});d.push(S.sql),s.push(...S.params)}if(a.platformSource&&(d.push(`COALESCE(NULLIF(s.platform_source, ''), '${h}') = ?`),s.push(b(a.platformSource))),a.dateRange){let{start:S,end:f}=a.dateRange;S!=null&&S!==""&&(d.push("up.created_at_epoch >= ?"),s.push(q(S,"start"))),f!=null&&f!==""&&(d.push("up.created_at_epoch <= ?"),s.push(q(f,"end")))}if(!e){if(d.length===0)return[];let S=`WHERE ${d.join(" AND ")}`,N=`
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${h}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${S}
        ${i==="date_asc"?"ORDER BY up.created_at_epoch ASC, up.id ASC":"ORDER BY up.created_at_epoch DESC, up.id DESC"}
        LIMIT ? OFFSET ?
      `;return s.push(r,o),this.db.prepare(N).all(...s)}let l=/\s/.test(e.trim())?[...new Set(e.split(/[^\p{L}\p{N}]+/u).filter(S=>S.length>=3))].slice(0,50):[],u=l.length>1?l:[e],E=S=>`%${S.replace(/[\\%_]/g,"\\$&")}%`,p=u.map(()=>"up.prompt_text LIKE ? ESCAPE '\\'").join(" OR ");d.push(`(${p})`),s.push(...u.map(E));let m=`WHERE ${d.join(" AND ")}`,g=i==="date_asc"?"up.created_at_epoch ASC, up.id ASC":"up.created_at_epoch DESC, up.id DESC",L="";u.length>1&&i==="relevance"&&(L=u.map(()=>"(up.prompt_text LIKE ? ESCAPE '\\')").join(" + ")+" DESC, ");let O=`ORDER BY ${L}${g}`,T=`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${h}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      ${m}
      ${O}
      LIMIT ? OFFSET ?
    `;return L&&s.push(...u.map(E)),s.push(r,o),this.db.prepare(T).all(...s)}close(){this.db.close()}};var br=4096;var Di=new Set(["set_title","set_prompt_session","remap_project"]),Ci=/^(?:0|[1-9][0-9]*)$/,Or=18446744073709551615n;function k(n){throw _.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:n}),new Error(`canonical content: ${n}`)}function St(n,e={}){return typeof n!="string"||!Ci.test(n)?k("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(n)>Or&&k("decimal value exceeds uint64"),e.positive&&n==="0"&&k("decimal value must be positive"),n)}function cs(n){let e=St(n);return BigInt(e)===Or&&k("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function yi(n){(n===null||typeof n!="object"||Array.isArray(n))&&k("mutation must be an object");let e=n;if((typeof e.op!="string"||!Di.has(e.op))&&k("unsupported mutation op"),e.op==="set_title"){let o=Ke(e,["fields","op","target"],"set_title"),i=gt(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&k("set_title target requires a session identifier");for(let d of["memory_session_id","content_session_id","platform_source"])i[d]!==void 0&&oe(i[d],d);let a=Ke(o.fields,["custom_title"],"set_title.fields");oe(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=Ke(e,["fields","op","target"],"set_prompt_session"),i=Ke(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");Li(i.origin_device_id),St(i.origin_local_id);let a=gt(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");oe(a.memory_session_id,"memory_session_id");for(let d of["content_session_id","platform_source","project"])a[d]!==void 0&&oe(a[d],d);return}let t=Ke(e,["fields","op","where"],"remap_project"),s=gt(t.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");s.project!==void 0&&oe(s.project,"project"),s.memory_session_id!==void 0&&oe(s.memory_session_id,"memory_session_id"),s.merged_into_project_is_null!==void 0&&s.merged_into_project_is_null!==!0&&k("merged_into_project_is_null may only be true"),Object.keys(s).length===0&&k("remap_project where is empty");let r=gt(t.fields,["merged_into_project","project"],"remap_project.fields");r.project!==void 0&&oe(r.project,"project"),r.merged_into_project!==void 0&&oe(r.merged_into_project,"merged_into_project"),Object.keys(r).length===0&&k("remap_project fields are empty")}function ls(n){yi(n)}function Li(n){return typeof n!="string"||n.length===0||Buffer.byteLength(n,"utf8")>128?k("origin_device_id must be a non-empty string of at most 128 UTF-8 bytes"):n}function oe(n,e){return typeof n!="string"||n.length===0||n.trim().length===0||Buffer.byteLength(n,"utf8")>br?k(`${e} must be a non-blank string of at most ${br} UTF-8 bytes`):n}function Ke(n,e,t){if(n===null||typeof n!="object"||Array.isArray(n))return k(`${t} must be an object`);let s=n,r=Object.keys(s).sort(),o=[...e].sort();return(r.length!==o.length||r.some((i,a)=>i!==o[a]))&&k(`${t} must contain exactly: ${o.join(", ")}`),s}function gt(n,e,t){if(n===null||typeof n!="object"||Array.isArray(n))return k(`${t} must be an object`);let s=n,r=new Set(e),o=Object.keys(s).find(i=>!r.has(i));return o&&k(`${t} contains unknown field ${o}`),s}var C=n=>typeof n=="object"&&n!==null?JSON.stringify(n):n??null;function Ar(n){let e=[],t=[],s=new Set,r=new Set;for(let o of n){for(let i of o.files_read??[])!i||s.has(i)||(s.add(i),e.push(i));for(let i of o.files_modified??[])!i||r.has(i)||(r.add(i),t.push(i))}return{files_read:e,files_edited:t}}var Mi=200,vi=1e3,wi=56,Ui=57;function us(n,e,t,s){n?.start!==void 0&&(t.push(`${e} >= ?`),s.push(q(n.start,"start"))),n?.end!==void 0&&(t.push(`${e} <= ?`),s.push(q(n.end,"end")))}function Es(n){let e=Number(n);return Number.isSafeInteger(e)&&e>0?e:void 0}function _s(n){return typeof n.merged_into_project=="string"&&n.merged_into_project?[n.project,n.merged_into_project]:[n.project]}var ms=class{db;syncOpsEnabled;statementCache=new Map;constructor(e=et,t={}){this.syncOpsEnabled=t.syncOpsEnabled??!0,e instanceof ps.Database?this.db=e:(e!==":memory:"&&tt(v),this.db=new ps.Database(e)),Ne(this.db,K),lt(this.db),$(this.db)<K&&this.snapshotBeforeBranchSchema(),mn(this.db,K,ct),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureToolUseDisposition(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.migrateBranchSchema(),this.migrateDeletedSessionsSchema(),this.db.transaction(()=>this.ensureCommittedToolUsesTable()).immediate(),this.migrateToolUsePlatformIdentity(),this.ensureObservationFileIndex()}ensureObservationFileIndex(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 72").get()){$(this.db)<72&&this.db.run("PRAGMA user_version = 72");return}this.db.run(`CREATE TABLE IF NOT EXISTS observation_files (
        path TEXT NOT NULL,
        observation_id INTEGER NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
        PRIMARY KEY (path, observation_id)
      )`),this.db.run("CREATE INDEX IF NOT EXISTS idx_observation_files_observation ON observation_files(observation_id)");let e=t=>`SELECT o.id, je.value FROM observations o, json_each(o.${t}) je
         WHERE json_valid(o.${t}) AND json_type(o.${t}) = 'array' AND je.type = 'text'`;this.db.run(`INSERT OR IGNORE INTO observation_files(observation_id, path)
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,new Date().toISOString()),$(this.db)<72&&this.db.run("PRAGMA user_version = 72")}).immediate()}indexObservationFiles(e,t,s){let r=new Set;for(let i of[...t,...s])typeof i=="string"&&i.length>0&&r.add(i);if(r.size===0)return;let o=this.db.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of r)o.run(i,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let t of["native_prompt_id","native_prompt_hash"])e.some(s=>s.name===t)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${t} TEXT`);this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`)}).immediate()}refreshUnicodeTitleNormKeys(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 65").get())return;let e=this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),t=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let s of Ie(e)){let r=s;t.run(He(r.project,r.platform_source,r.title,Re(r.agent_id,r.agent_type)),r.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),t.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(t=>t.name)}hasUniqueIndexOnColumns(e,t){return this.db.query(`PRAGMA index_list(${e})`).all().some(r=>{if(r.unique!==1)return!1;let o=this.getIndexColumns(r.name);return o.length===t.length&&o.every((i,a)=>i===t[a])})}resolvePromptSessionDbId(e,t,s){if(t!==void 0)return t;let r=s?b(s):void 0;return r?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(h,r,e)?.id??null:this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${h}')
        WHEN '${h}' THEN 0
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(wi,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),s=this.db.query("PRAGMA table_info(pending_messages)").all().some(r=>r.name==="worker_pid");if(!(e&&!s)){if(s)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),_.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(r){_.warn("DB","Failed to drop worker_pid column from pending_messages",{},r instanceof Error?r:new Error(String(r)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),t=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),s=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!t&&s&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${h}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${h}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),t){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let a=i instanceof Error?i:new Error(String(i));throw _.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
      CREATE TABLE sdk_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT '${h}',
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
        COALESCE(NULLIF(platform_source, ''), '${h}'),
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      FROM sdk_sessions
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let r=this.db.query("PRAGMA table_info(user_prompts)").all().some(d=>d.name==="session_db_id"),i=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(d=>d.table==="sdk_sessions"&&d.from==="content_session_id");if(e&&r&&!i)return;let a=r?`COALESCE(up.session_db_id, (
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${h}')
            WHEN '${h}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        ))`:`(
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${h}')
            WHEN '${h}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,a),this.db.run("COMMIT")}catch(d){this.db.run("ROLLBACK");let c=d instanceof Error?d:new Error(String(d));throw _.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},c),d}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,t){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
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
    `),this.db.run("DROP TABLE user_prompts"),this.db.run("ALTER TABLE user_prompts_new RENAME TO user_prompts"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString())}ensurePendingMessagesSessionToolUniqueIndex(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(35);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString());return}let s=this.hasUniqueIndexOnColumns("pending_messages",["session_db_id","tool_use_id"]);if(!(e&&s)){this.db.run("BEGIN TRANSACTION");try{this.recreatePendingSessionToolUniqueIndex(e),this.db.run("COMMIT")}catch(r){this.db.run("ROLLBACK");let o=r instanceof Error?r:new Error(String(r));throw _.error("DB","Failed to recreate ux_pending_session_tool index, rolled back",{},o),r}}}recreatePendingSessionToolUniqueIndex(e){this.db.run("DROP INDEX IF EXISTS ux_pending_session_tool"),this.db.run(`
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
    `),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString())}ensureSyncedAtColumns(){for(let e of["observations","session_summaries","user_prompts"])this.db.query(`PRAGMA table_info(${e})`).all().some(r=>r.name==="synced_at")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN synced_at INTEGER`),_.debug("DB",`Added synced_at column to ${e} table`)),this.db.run(`CREATE INDEX IF NOT EXISTS idx_${e}_unsynced ON ${e}(id) WHERE synced_at IS NULL`);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(39,new Date().toISOString())}ensureSyncOriginColumns(){for(let e of["observations","session_summaries","user_prompts"]){let t=this.db.query(`PRAGMA table_info(${e})`).all(),s=new Set(t.map(r=>r.name));s.has("origin_device_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_device_id TEXT`),_.debug("DB",`Added origin_device_id column to ${e} table`)),s.has("origin_local_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_local_id TEXT`),_.debug("DB",`Added origin_local_id column to ${e} table`)),s.has("sync_rev")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`),_.debug("DB",`Added sync_rev column to ${e} table`)),this.db.run(`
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
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(t=>t.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],t=(i,a)=>this.db.query(`PRAGMA table_info(${i})`).all().find(d=>d.name===a),s=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>s(t(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let a=this.db.query(`PRAGMA table_info(${i.table})`).all(),d=a.find(l=>l.name===i.column);if(!d)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let l of Ie(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let u=l;if(u.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is REAL and unrecoverably rounded`);if(u.storage_type!=="integer"&&u.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} has unsupported ${u.storage_type} storage`);try{St(u.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is not a positive canonical uint64 revision`)}}if(s(d))continue;if(a.some(l=>l.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let c=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${i.table}
          WHERE ${i.temporary} <> CAST(${i.column} AS TEXT)
          LIMIT 1
        `).get();if(c)throw new Error(`schema v46: failed to copy ${i.table}.${i.column} row ${c.row_id} exactly`);this.db.run(`ALTER TABLE ${i.table} DROP COLUMN ${i.column}`),this.db.run(`ALTER TABLE ${i.table} RENAME COLUMN ${i.temporary} TO ${i.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){this.db.run(`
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
    `);let s=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!s){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:l,kind:u}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${l}
            WHERE origin_device_id IS NULL
          `).run(u),this.db.prepare(`
            UPDATE ${l} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let c=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,c),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,c)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&t)return;let o=Date.parse(s.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${s.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:d}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${a}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(d,o);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let t=0;this.db.transaction(()=>{let r=this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, origin_device_id, CAST(sync_rev AS TEXT) AS sync_rev
        FROM observations
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `).all();t=r.length,this.db.run(`
        UPDATE observations
        SET concepts = (
          SELECT json_group_array(
            CASE WHEN instr(value, ':') > 0
                 THEN trim(substr(value, 1, instr(value, ':') - 1))
                 ELSE value END)
          FROM json_each(observations.concepts))
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `);for(let o of r){if(o.origin_device_id!==null)continue;let i=cs(o.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(i,o.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),_.debug("DB",`Normalized prefixed concept tags in ${t} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),t=this.db.query("PRAGMA table_info(pending_messages)").all(),s=new Set(t.map(i=>i.name)),o=["retry_count","failed_at_epoch","completed_at_epoch"].filter(i=>s.has(i));if(!(e&&o.length===0)){if(o.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let i of o)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${i}`),_.debug("DB",`Dropped dead column ${i} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK"),_.warn("DB","Failed to drop dead columns from pending_messages",{},i instanceof Error?i:new Error(String(i)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString())}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(s=>s.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),_.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),_.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),_.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),_.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let t=this.db.prepare(`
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
    `),_.warn("DB",`Created ${t} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(s=>s.table==="sdk_sessions"&&s.from==="memory_session_id"&&s.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,t,s){let r=this.db.query(`PRAGMA table_info(${e})`).all(),o=r.filter(i=>!s.includes(i.name));for(let i of o){let a=i.type?` ${i.type}`:"",d=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${t} ADD COLUMN "${i.name}"${a}${d}`),_.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return r.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}_.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let s=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!s.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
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
    `);for(let a of o){let d=a.type?` ${a.type}`:"",c=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${d}${c}`),_.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...s,...o.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
      INSERT INTO session_summaries_new (${i})
      SELECT ${i}
      FROM session_summaries
    `),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("session_summaries"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString()),_.debug("DB","Successfully removed UNIQUE constraint from session_summaries.memory_session_id")}addObservationHierarchicalFields(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(8))return;if(this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="title")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString());return}_.debug("DB","Adding hierarchical fields to observations table"),this.db.run(`
      ALTER TABLE observations ADD COLUMN title TEXT;
      ALTER TABLE observations ADD COLUMN subtitle TEXT;
      ALTER TABLE observations ADD COLUMN facts TEXT;
      ALTER TABLE observations ADD COLUMN narrative TEXT;
      ALTER TABLE observations ADD COLUMN concepts TEXT;
      ALTER TABLE observations ADD COLUMN files_read TEXT;
      ALTER TABLE observations ADD COLUMN files_modified TEXT;
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString()),_.debug("DB","Successfully added hierarchical fields to observations table")}makeObservationsTextNullable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(9))return;let s=this.db.query("PRAGMA table_info(observations)").all().find(r=>r.name==="text");if(!s||s.notnull===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString());return}_.debug("DB","Making observations.text nullable"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("observations"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.db.run(`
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
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),_.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let t=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(t).length>0&&(this.db.run(`INSERT INTO ${t}(${t}) VALUES('rebuild')`),this.db.run(e==="observations"?We:Ge))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}_.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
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
    `),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString()),_.debug("DB","Successfully created user_prompts table")}ensureDiscoveryTokensColumn(){this.db.query("PRAGMA table_info(observations)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),_.debug("DB","Added discovery_tokens column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),_.debug("DB","Added discovery_tokens column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(11,new Date().toISOString())}createPendingMessagesTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(16))return;if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString());return}_.debug("DB","Creating pending_messages table"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),_.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;_.debug("DB","Checking session ID columns for semantic clarity rename");let t=0,s=(r,o,i)=>{let a=this.db.query(`PRAGMA table_info(${r})`).all(),d=a.some(l=>l.name===o);return a.some(l=>l.name===i)?!1:d?(this.db.run(`ALTER TABLE ${r} RENAME COLUMN ${o} TO ${i}`),_.debug("DB",`Renamed ${r}.${o} to ${i}`),!0):(_.warn("DB",`Column ${o} not found in ${r}, skipping rename`),!1)};s("sdk_sessions","claude_session_id","content_session_id")&&t++,s("sdk_sessions","sdk_session_id","memory_session_id")&&t++,s("pending_messages","claude_session_id","content_session_id")&&t++,s("observations","sdk_session_id","memory_session_id")&&t++,s("session_summaries","sdk_session_id","memory_session_id")&&t++,s("user_prompts","claude_session_id","content_session_id")&&t++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),t>0?_.debug("DB",`Successfully renamed ${t} session ID columns`):_.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(r=>r.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),_.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),t=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!t){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}_.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let s=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],r=`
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
    `,d=`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(r,s,o)),t&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,i,d)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),_.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(c){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),c instanceof Error?c:new Error(String(c))}}recreateObservationsWithCascade(e,t,s){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(s),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,t,s){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(s),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),_.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),s=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="custom_title");e&&s||(s||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),_.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let t=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),r=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&t&&r||(t||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${h}'`),_.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${h}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),r||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),t=e.some(r=>r.name==="generated_by_model"),s=e.some(r=>r.name==="relevance_count");t&&s||(t||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),s||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),t=e.some(r=>r.name==="observed_model"),s=e.some(r=>r.name==="observed_billing");t&&s||(t||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),s||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}migrateToolUsePlatformIdentity(){this.db.transaction(()=>{qt(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,new Date().toISOString()),$(this.db)<71&&this.db.run("PRAGMA user_version = 71")}).immediate()}ensureToolUsesTable(){qt(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString())}ensureToolUseDisposition(){Mn(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString())}ensureWorkStateTable(){Wn(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString())}migrateBranchSchema(){this.db.transaction(()=>{Zn(this.db),er(this.db);let e=this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)");try{let t=new Date().toISOString();e.run(67,t),e.run(68,t)}finally{e.finalize()}$(this.db)<68&&this.db.run("PRAGMA user_version = 68")}).immediate()}migrateDeletedSessionsSchema(){this.db.transaction(()=>{Yn(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,new Date().toISOString()),$(this.db)<69&&this.db.run("PRAGMA user_version = 69")}).immediate()}snapshotBeforeBranchSchema(){try{if(!this.db.query("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get())return;let s=this.db.query("PRAGMA database_list").all().find(r=>r.name==="main")?.file;if(!s||Nt.default.basename(s)!==fe)return;new Et({dataDir:Nt.default.dirname(Nt.default.resolve(s)),enabled:!0}).takeSnapshot()}catch(e){_.warn("DB","Could not snapshot memory before the branch schema migration; continuing",{},e instanceof Error?e:new Error(String(e)))}}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,new Date().toISOString()),$(this.db)<70&&this.db.run("PRAGMA user_version = 70")}hasCommittedToolUse(e,t,s){return!t||!s?!1:this.db.prepare(`SELECT 1 FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?`).get(b(e),t,s)!=null}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let t=this.db.prepare(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),s=b(e.platformSource),r=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&t.run(s,e.contentSessionId,o,r)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,t){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,t)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(t=>t.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(t=>t.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Ui,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(s=>s.name),t=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||t.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(We)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(Ge)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(s){throw this.db.run("ROLLBACK"),_.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},s instanceof Error?s:new Error(String(s))),s}_.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:t.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(s=>s.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let t="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let s=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(t);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(t),s.changes>0&&_.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:s.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(t=>t.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),_.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(t=>t.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),_.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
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
    `),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_advisor_calls_tool_use ON advisor_calls(tool_use_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_session ON advisor_calls(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project ON advisor_calls(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project_nocase ON advisor_calls(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_occurred ON advisor_calls(occurred_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(58,new Date().toISOString())}recordAdvisorCall(e){let t=new Date,s=this.db.prepare(`
      INSERT OR IGNORE INTO advisor_calls
      (session_db_id, content_session_id, project, platform_source, tool_use_id, advisor_model, cwd, last_user_message, transcript_path, transcript_byte_offset, advice, occurred_at_epoch, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,t.toISOString(),t.getTime());return s.changes>0?{id:Number(s.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,t,s,r){let o="SELECT * FROM advisor_calls",i=[],a=[];s?(a.push("project COLLATE NOCASE = ?"),i.push(s)):(a.push("project != ?"),i.push(Ce)),r&&(a.push("platform_source = ?"),i.push(r)),o+=` WHERE ${a.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(t+1,e);let d=this.db.prepare(o).all(...i);return{items:d.slice(0,t),hasMore:d.length>t,offset:e,limit:t}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),t=this.db.query("PRAGMA table_info(observations)").all(),s=t.some(i=>i.name==="agent_type"),r=t.some(i=>i.name==="agent_id");s||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),r||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(d=>d.name==="agent_type"),a=o.some(d=>d.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(r=>r.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(r){this.db.run("ROLLBACK");let o=r instanceof Error?r:new Error(String(r));throw _.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),r}}dedupePendingMessagesByToolUseId(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let t=this.db.query("PRAGMA table_info(observations)").all(),s=t.some(o=>o.name==="memory_session_id"),r=t.some(o=>o.name==="content_hash");if(!s||!r){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let i=o instanceof Error?o:new Error(String(o));throw _.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},i),o}}dedupeObservationsByContentHash(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString())}addObservationsMetadataColumn(){this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="metadata")||(this.db.run("ALTER TABLE observations ADD COLUMN metadata TEXT"),_.debug("DB","Added metadata column to observations table (#2116)")),this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_observations_source_fingerprint ON observations(
        project,
        CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END,
        id DESC
      ) WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END IS NOT NULL
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(30,new Date().toISOString())}updateMemorySessionId(e,t){let s=this.db.prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE id = ?
    `).get(e);!s||s.memory_session_id===t||this.db.transaction(()=>{this.db.prepare(`
        UPDATE sdk_sessions
        SET memory_session_id = ?
        WHERE id = ?
      `).run(t,e),this.db.prepare(`
        UPDATE tool_uses
        SET memory_session_id = ?
        WHERE session_db_id = ?
      `).run(t,e),t&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,t){if(!this.syncOpsEnabled)return;let s=JSON.parse(JSON.stringify(t));if(s.op==="set_prompt_session"){let r=s.target;r?.origin_device_id===null&&(r.origin_device_id="self")}ls(s),t.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(t.target?.origin_device_id??null,String(t.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,Ye.randomUUID)(),String(e),JSON.stringify(t),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let t=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!t?.memory_session_id)return;this.db.transaction(()=>{let r=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(r.length===0)return;let o=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let i of r){let a=cs(i.sync_rev);o.run(a,i.id),this.enqueueMutationOp(a,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:i.id},fields:{memory_session_id:t.memory_session_id,project:t.project,content_session_id:t.content_session_id,platform_source:t.platform_source}})}})()}markSessionCompleted(e){let t=Date.now(),s=new Date(t).toISOString();this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'completed', completed_at = ?, completed_at_epoch = ?
      WHERE id = ?
    `).run(s,t,e)}reopenCompletedSession(e){this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'active', completed_at = NULL, completed_at_epoch = NULL
      WHERE id = ? AND status = 'completed'
    `).run(e)}ensureMemorySessionIdRegistered(e,t,s){let r=this.db.prepare(`
      SELECT id, memory_session_id, worker_port FROM sdk_sessions WHERE id = ?
    `).get(e);if(!r)throw new Error(`Session ${e} not found in sdk_sessions`);return r.memory_session_id===null?(this.db.transaction(()=>{this.db.prepare(`
          UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?
        `).run(t,e),this.requeuePromptSync(e)})(),_.info("DB","Registered memory_session_id before storage (FK fix)",{sessionDbId:e,newId:t})):r.memory_session_id!==t&&_.debug("DB","Keeping the registered memory_session_id",{sessionDbId:e,registered:r.memory_session_id,offered:t}),typeof s=="number"&&r.worker_port!==s&&this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(s,e),r.memory_session_id??t}getProjectReadKeys(e){return Wt(this.db,e)}getAllProjects(e){let t=e?b(e):void 0,s=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
    `,r=[Ce];return t&&(s+=" AND COALESCE(platform_source, ?) = ?",r.push(h,t)),s+=" ORDER BY project ASC",this.db.prepare(s).all(...r).map(i=>i.project)}getProjectCatalog(){let e=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${h}') as platform_source,
        project,
        MAX(started_at_epoch) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
      GROUP BY COALESCE(platform_source, '${h}'), project
      ORDER BY latest_epoch DESC
    `).all(Ce),t=[],s=new Set,r=new Map;for(let i of e){let a=b(i.platform_source),d=r.get(a);d||r.set(a,d=new Set),d.add(i.project),s.has(i.project)||(s.add(i.project),t.push(i.project))}let o=Cn([...r.keys()]);return{projects:t,sources:o,projectsBySource:Object.fromEntries(o.map(i=>[i,[...r.get(i)??[]]]))}}getSessionCatalog(e={}){let t=Math.min(Math.max(Math.trunc(e.limit??Mi),1),vi),s=Math.max(Math.trunc(e.offset??0),0),r=`
      SELECT
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${h}') as platform_source,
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
    `,o=[Ce];e.project&&(r+=" AND s.project COLLATE NOCASE = ?",o.push(e.project)),e.platformSource&&(r+=` AND COALESCE(s.platform_source, '${h}') = ?`,o.push(b(e.platformSource))),r+=" ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ? OFFSET ?",o.push(t+1,s);let i=this.db.prepare(r).all(...o);return{sessions:i.slice(0,t),hasMore:i.length>t}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${h}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,t,s,r){return fr(this.db,e,je(t),s,this.resolvePromptSessionDbId(e,r)??void 0)}getRecentSessionsWithStatus(e,t=3,s){let r=this.getProjectReadKeys([e]),o=V("s",r.length?r:[e],{includeMerged:!1}),i=[...o.params],a="";return s&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${h}') = ?`,i.push(b(s))),i.push(t),this.db.prepare(`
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
    `).all(...i)}getObservationsForSession(e,t){let s=[e],r="";return t&&(r=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${h}') = ?
        )
      `,s.push(b(t))),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${r}
      ORDER BY created_at_epoch ASC
    `).all(...s)}getObservationById(e,t){return t?this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), '${h}') = ?
    `).get(e,b(t))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return Pn(this.db,e)}linkToolUsesToObservation(e){return xn(this.db,e)}setToolUseDisposition(e){return vn(this.db,e)}findSessionsWithPendingToolUses(e){return wn(this.db,e)}getPendingToolUses(e,t){return Un(this.db,e,t)}getToolUsesByIds(e,t={}){return Xn(this.db,e,t)}queryToolUseIndex(e={}){return $n(this.db,e)}queryToolUses(e={}){return Fn(this.db,e)}appendWorkStateEntry(e){let t=Gn(this.db,e);return re({projects:[e.project]},"appendWorkStateEntry"),t}getWorkStateEntries(e,t){return jn(Kn(this.db,this.getProjectReadKeys(e),t),e)}countToolUses(e={}){return Hn(this.db,e)}getObservationsByIds(e,t={}){if(e.length===0)return[];let{orderBy:s="date_desc",platformSource:r,type:o,concepts:i,files:a}=t,d=Es(t.limit),c=Y(t),l=s==="relevance",u=s==="date_asc"?"ASC":"DESC",E=l?"":`ORDER BY o.created_at_epoch ${u}, o.id ${u}`,p=d&&!l?"LIMIT ?":"",m=[JSON.stringify(e)],g=[];if(us(t.dateRange,"o.created_at_epoch",g,m),c.length>0){let N=V("o",c,{includeMerged:!0});g.push(N.sql),m.push(...N.params)}if(r&&(g.push(`COALESCE(NULLIF(s.platform_source, ''), '${h}') = ?`),m.push(b(r))),o)if(Array.isArray(o)){let N=o.map(()=>"?").join(",");g.push(`o.type IN (${N})`),m.push(...o)}else g.push("o.type = ?"),m.push(o);if(i){let N=Array.isArray(i)?i:[i],I=`CASE WHEN json_valid(o.concepts) THEN CASE
        WHEN json_type(o.concepts) = 'array' THEN o.concepts
        WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
        ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`,A=N.map(()=>`EXISTS (SELECT 1 FROM json_each(${I}) WHERE type = 'text' AND value = ?)`);A.length>0&&(m.push(...N),g.push(`(${A.join(" OR ")})`))}if(a){let N=Array.isArray(a)?a:[a],I=R=>`CASE WHEN json_valid(${R}) THEN CASE WHEN json_type(${R}) = 'array' THEN ${R} ELSE '[]' END ELSE '[]' END`,A=N.map(()=>`(EXISTS (SELECT 1 FROM json_each(${I("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${I("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);A.length>0&&(N.forEach(R=>{let x=R.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");m.push(`%${x}%`,`%${x}%`)}),g.push(`(${A.join(" OR ")})`))}let L=g.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${g.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";p&&m.push(d);let T=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${L}
      ${E}
      ${p}
    `).all(...m);if(!l)return T;let S=new Map(T.map(N=>[N.id,N])),f=e.map(N=>S.get(N)).filter(N=>!!N);return d?f.slice(0,d):f}getSummaryForSession(e,t){let s=[e],r="";return t&&(r=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${h}') = ?
        )
      `,s.push(b(t))),this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${r}
      ORDER BY created_at_epoch DESC, id DESC
      LIMIT 1
    `).get(...s)||null}getSessionById(e){return this.db.prepare(`
      SELECT id, content_session_id, memory_session_id, project,
             COALESCE(platform_source, '${h}') as platform_source,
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
    `).get(h,b(t),e)?.id??null}setSessionObservedMetadata(e,t,s){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(t||null,s||null,e)}getSdkSessionsBySessionIds(e,t=[]){if(e.length===0&&t.length===0)return[];let s=[...new Set(e),...new Set(t)],r=new Map;for(let o=0;o<s.length;o+=500){let i=s.slice(o,o+500),a=i.filter(u=>typeof u=="string"),d=i.filter(u=>typeof u=="number"),c=[];a.length&&c.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),d.length&&c.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${d.map(()=>"?").join(",")}))`);let l=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${h}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${c.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let u of l.all(...i))r.set(u.id,u)}return[...r.values()].sort((o,i)=>i.started_at_epoch-o.started_at_epoch)}getPromptNumberFromUserPrompts(e,t,s){let r=this.resolvePromptSessionDbId(e,t),o=r!==null?"session_db_id = ?":"content_session_id = ?",i=r!==null?r:e;return s!==void 0?this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${o} AND created_at_epoch <= ?
      `).get(i,s).count:this.db.prepare(`
      SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${o}
    `).get(i).count}getLatestPromptTextFromUserPrompts(e,t){let s=this.resolvePromptSessionDbId(e,t),r=s!==null?"session_db_id = ?":"content_session_id = ?",o=s!==null?s:e;return this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE ${r}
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
    `).get(e,t)?.prompt_text??null}isSessionDeleted(e,t,s){return Vn(this.db,e,t,s)}restoreDeletedSession(e,t){return this.db.prepare("DELETE FROM deleted_sessions WHERE content_session_id = ? AND platform_source = ?").run(e,b(t)).changes>0}createSDKSession(e,t,s,r,o){let i=new Date,a=i.getTime(),d=o?b(o):h;if(this.isSessionDeleted(e,d))return 0;let c=je(s);return r&&this.validateSetTitleMutation(e,d,r),this.db.transaction(()=>{let l=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(h,d,e);if(l){if(t&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(t,l.id),c&&c!==rs&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(c,l.id,rs),r){let E=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(l.id);E&&E.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(r,l.id),this.enqueueSetTitleOp(e,d,r))}return l.id}let u=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,t,d,c,r||null,i.toISOString(),a);return r&&this.enqueueSetTitleOp(e,d,r),Number(u.lastInsertRowid)}).immediate()}setSessionCwd(e,t,s){t.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(t,s??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}enqueueSetTitleOp(e,t,s){let r=this.validateSetTitleMutation(e,t,s);this.enqueueMutationOp("1",r)}validateSetTitleMutation(e,t,s){let r={op:"set_title",target:{content_session_id:e,platform_source:t},fields:{custom_title:s}};return ls(r),r}saveUserPrompt(e,t,s,r,o,i){let a=new Date,d=a.getTime(),c=je(s),l=this.resolvePromptSessionDbId(e,r);return this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(l,e,t,c,a.toISOString(),d,o??null,i??null).lastInsertRowid}saveNativeUserPrompt(e,t,s,r,o=r){if(!s||s.length>256||/[\s\x00-\x1f\x7f]/.test(s))throw new Error("Invalid native prompt identity");let i=je(r),a=(0,Ye.createHash)("sha256").update(Tt(o).trim()).digest("hex");return this.db.transaction(()=>{let d=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(t,s);if(d){if(d.native_prompt_hash!==a)throw new Error("Native prompt identity was reused with different text");return{id:d.id,promptNumber:d.prompt_number,duplicate:!0}}let c=this.getPromptNumberFromUserPrompts(e,t)+1;return this.reopenCompletedSession(t),{id:this.saveUserPrompt(e,c,i,t,s,a),promptNumber:c,duplicate:!1}}).immediate()}getUserPrompt(e,t,s){let r=this.resolvePromptSessionDbId(e,s);return r!==null?this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(r,t)?.prompt_text??null:this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,t)?.prompt_text??null}dedupConfig(){let e=j.loadFromFile(ae),t=(r,o)=>{let i=Number(e[r]);return Number.isFinite(i)?i:o},s=(r,o)=>Math.trunc(t(r,o));return{enabled:e.MEMINDEX_DEDUP_ENABLED==="true",cosineThreshold:t("MEMINDEX_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:s("MEMINDEX_DEDUP_IDF_VETO_DF",10),minSharedTokens:s("MEMINDEX_DEDUP_MIN_SHARED_TOKENS",2),maxScan:s("MEMINDEX_DEDUP_MAX_SCAN",2e3),maxBackfillRows:s("MEMINDEX_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:s("MEMINDEX_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,t=100,s){let r="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=s??null;return e?this.db.prepare(`${r}WHERE c.project = ? AND ${o}${i}`).all(e,a,a,t):this.db.prepare(`${r}WHERE ${o}${i}`).all(a,a,t)}resolveDedupCandidate(e,t){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(t,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return pr(this.db,this.dedupConfig())}maintainDedupOnInsert(e,t,s,r){dr(this.db,e,s),_r(this.db,e,r.minProjectDocs)&&mr(this.db,e,t,s,r)}storeObservation(e,t,s,r,o=0,i,a,d={}){if(!Kt(s.title))throw new Error("storeObservation requires a non-empty title");let c=this.storeObservations(e,t,[s],null,r,o,i,a,d);return{id:c.observationIds[0],createdAtEpoch:c.createdAtEpoch,mergedIntoExisting:c.mergedIntoExisting[0]??!1}}storeSummary(e,t,s,r,o=0,i){let a=i??Date.now(),d=new Date(a).toISOString(),l=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,t,s.request,s.investigated,s.learned,s.completed,s.next_steps,JSON.stringify(s.files_read??[]),JSON.stringify(s.files_edited??[]),s.notes,r||null,o,d,a);return re({projects:[t]},"storeSummary"),{id:Number(l.lastInsertRowid),createdAtEpoch:a}}storeObservations(e,t,s,r,o,i=0,a,d,c={}){let l=a??Date.now(),u=new Date(l).toISOString(),E=Dn(l),p=new Date(l),m=this.dedupConfig(),g=b(this.db.prepare("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),O=this.db.transaction(()=>{let T=[],S=[],f=[],N=this.db.prepare(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced, branch)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),I=this.db.prepare("SELECT id, type, subtitle, facts, concepts FROM observations WHERE memory_session_id = ? AND content_hash = ?");for(let R of s){if(!Kt(R.title)){_.debug("DB","Skipping observation with empty title");continue}let x=In(e,R.title,R.narrative),ie=pt(x,R),z=x,be=I.get(e,ie);if(be){$e(this.db,be.id,p),T.push(be.id),S.push(!1);continue}let fs=He(t,g,R.title,Re(R.agent_id,R.agent_type));if(m.enabled){let Ee=I.get(e,z);if(Ee&&pt(x,Ee)!==ie&&(z=ie,Ee=null),Ee){$e(this.db,Ee.id,p),T.push(Ee.id),S.push(!1);continue}let Ve=c.skipTitleDedup?null:ar(this.db,t,fs,R.title);if(Ve){this.db.prepare("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(Ve.id),$e(this.db,Ve.id,p),T.push(Ve.id),S.push(!0);continue}}let Ts=()=>N.all(e,t,R.type,R.title,R.subtitle,JSON.stringify(R.facts),R.narrative,JSON.stringify(R.concepts),JSON.stringify(R.files_read),JSON.stringify(R.files_modified),o||null,i,R.agent_type??null,R.agent_id??null,z,u,l,d||null,R.metadata??null,fs,E.dates,E.lastReinforced,c.branch??null)[0],ne=Ts(),ue=ne?null:I.get(e,z);if(ue&&z===x&&pt(x,ue)!==ie&&(z=ie,ne=Ts(),ue=ne?null:I.get(e,z)),ne){m.enabled&&this.maintainDedupOnInsert(t,ne.id,R.title,m),this.indexObservationFiles(ne.id,R.files_read,R.files_modified),T.push(ne.id),S.push(!1),f.push(ne.id);continue}if(!ue)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${z}`);$e(this.db,ue.id,p),T.push(ue.id),S.push(!1)}let A=null;if(r){let R=Ar(s),x=r.files_read??R.files_read,ie=r.files_edited??R.files_edited,be=this.db.prepare(`
          INSERT INTO session_summaries
          (memory_session_id, project, request, investigated, learned, completed,
           next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(e,t,r.request,r.investigated,r.learned,r.completed,r.next_steps,JSON.stringify(x),JSON.stringify(ie),r.notes,o||null,i,u,l);A=Number(be.lastInsertRowid)}return c.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(c.committedToolUses),{observationIds:T,mergedIntoExisting:S,insertedObservationIds:f,summaryId:A,createdAtEpoch:l}}).immediate();return re({projects:[t]},"storeObservations"),O}updateDiscoveryTokens(e,t,s){if(e.length===0&&t===null)return;let r=new Set;this.db.transaction(()=>{let o=this.db.prepare(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`);for(let i of e){let a=o.all(s,s,i,s);for(let d of a)for(let c of _s(d))r.add(c)}t!==null&&this.db.prepare(`UPDATE session_summaries SET discovery_tokens = ?,
          synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END WHERE id = ?`).run(s,s,t)})(),r.size>0&&re({projects:[...r]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,t={}){if(e.length===0)return[];let{orderBy:s="date_desc",platformSource:r}=t,o=Es(t.limit),i=Y(t),a=s==="relevance",d=s==="date_asc"?"ASC":"DESC",c=a?"":`ORDER BY ss.created_at_epoch ${d}, ss.id ${d}`,l=o&&!a?"LIMIT ?":"",u=[JSON.stringify(e)],E=[];if(us(t.dateRange,"ss.created_at_epoch",E,u),i.length>0){let T=V("ss",i,{includeMerged:!0});E.push(T.sql),u.push(...T.params)}r&&(E.push(`COALESCE(NULLIF(s.platform_source, ''), '${h}') = ?`),u.push(b(r)));let p=E.length>0?`AND ${E.join(" AND ")}`:"";l&&u.push(o);let g=this.db.prepare(`
      SELECT ss.*
      FROM session_summaries ss
      LEFT JOIN sdk_sessions s ON s.memory_session_id = ss.memory_session_id
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${p}
      ${c}
      ${l}
    `).all(...u);if(!a)return g;let L=new Map(g.map(T=>[T.id,T])),O=e.map(T=>L.get(T)).filter(T=>!!T);return o?O.slice(0,o):O}getUserPromptsByIds(e,t={}){if(e.length===0)return[];let{orderBy:s="date_desc",platformSource:r}=t,o=Es(t.limit),i=Y(t),a=s==="relevance",d=s==="date_asc"?"ASC":"DESC",c=a?"":`ORDER BY up.created_at_epoch ${d}, up.id ${d}`,l=o&&!a?"LIMIT ?":"",u=[JSON.stringify(e)],E=[];if(us(t.dateRange,"up.created_at_epoch",E,u),i.length>0){let T=V("s",i,{includeMerged:!1});E.push(T.sql),u.push(...T.params)}r&&(E.push(`COALESCE(NULLIF(s.platform_source, ''), '${h}') = ?`),u.push(b(r)));let p=E.length>0?`AND ${E.join(" AND ")}`:"";l&&u.push(o);let g=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${h}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${p}
      ${c}
      ${l}
    `).all(...u);if(!a)return g;let L=new Map(g.map(T=>[T.id,T])),O=e.map(T=>L.get(T)).filter(T=>!!T);return o?O.slice(0,o):O}getTimelineAroundTimestamp(e,t=10,s=10,r,o,i){return this.getTimelineAroundObservation(null,e,t,s,r,o,i)}getTimelineAroundObservation(e,t,s=10,r=10,o,i,a){let d=Y({project:o,projects:a}),c=i?b(i):void 0,l=(f,N,I=!1)=>{let A=[],R=[];if(d.length>0){let x=V(f,d,{includeMerged:I});A.push(x.sql),R.push(...x.params)}return c&&(A.push(`COALESCE(NULLIF(${N}.platform_source, ''), '${h}') = ?`),R.push(c)),{clause:A.length>0?`AND ${A.join(" AND ")}`:"",params:R}},u=l("o","src",!0),E=l("ss","src",!0),p=l("s","s"),m,g;if(e!==null){let f=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) <= (?, ?) ${u.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,N=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) >= (?, ?) ${u.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let I=this.db.prepare(f).all(t,e,...u.params,s+1),A=this.db.prepare(N).all(t,e,...u.params,r+1);if(I.length===0&&A.length===0)return{observations:[],sessions:[],prompts:[]};m=I.length>0?I[I.length-1].created_at_epoch:t,g=A.length>0?A[A.length-1].created_at_epoch:t}catch(I){return I instanceof Error?_.error("DB","Error getting boundary observations",{project:o},I):_.error("DB","Error getting boundary observations with non-Error",{},new Error(String(I))),{observations:[],sessions:[],prompts:[]}}}else{let f=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch < ? ${u.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,N=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch > ? ${u.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let I=this.db.prepare(f).all(t,...u.params,s),A=this.db.prepare(N).all(t,...u.params,r);m=I.length>0?I[I.length-1].created_at_epoch:t,g=A.length>0?A[A.length-1].created_at_epoch:t}catch(I){return I instanceof Error?_.error("DB","Error getting boundary timestamps",{project:o},I):_.error("DB","Error getting boundary timestamps with non-Error",{},new Error(String(I))),{observations:[],sessions:[],prompts:[]}}}for(let f of[{alias:"ss",from:"session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id",scope:E},{alias:"up",from:"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id",scope:p}])for(let N of[{comparison:"<",order:"DESC",depth:s},{comparison:">",order:"ASC",depth:r}]){if(N.depth===0)continue;let A=this.db.prepare(`
          SELECT ${f.alias}.created_at_epoch
          FROM ${f.from}
          WHERE ${f.alias}.created_at_epoch ${N.comparison} ? ${f.scope.clause}
          ORDER BY ${f.alias}.created_at_epoch ${N.order}
          LIMIT ?
        `).all(t,...f.scope.params,N.depth).at(-1)?.created_at_epoch??t;m=Math.min(m,A),g=Math.max(g,A)}let L=(f,N,I,A)=>this.db.prepare(`
      SELECT * FROM (
        SELECT ${f} FROM ${N}
        WHERE ${I}.created_at_epoch >= ? AND ${I}.created_at_epoch < ? ${A.clause}
        ORDER BY ${I}.created_at_epoch DESC, ${I}.id DESC LIMIT ?
      )
      UNION ALL
      SELECT ${f} FROM ${N}
      WHERE ${I}.created_at_epoch = ? ${A.clause}
      UNION ALL
      SELECT * FROM (
        SELECT ${f} FROM ${N}
        WHERE ${I}.created_at_epoch > ? AND ${I}.created_at_epoch <= ? ${A.clause}
        ORDER BY ${I}.created_at_epoch ASC, ${I}.id ASC LIMIT ?
      )
      ORDER BY created_at_epoch ASC, id ASC
    `).all(m,t,...A.params,s,t,...A.params,t,g,...A.params,r),O=L("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",u),T=L("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",E),S=L(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${h}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",p);return{observations:O,sessions:T.map(f=>({id:f.id,memory_session_id:f.memory_session_id,project:f.project,request:f.request,completed:f.completed,next_steps:f.next_steps,created_at:f.created_at,created_at_epoch:f.created_at_epoch})),prompts:S.map(f=>({id:f.id,content_session_id:f.content_session_id,prompt_number:f.prompt_number,prompt_text:f.prompt_text,project:f.project,platform_source:f.platform_source,created_at:f.created_at,created_at_epoch:f.created_at_epoch}))}}getOrCreateManualSession(e,t=h){let s=b(t),r=`manual-${e}-${s}`,o=`manual-content-${e}-${s}`,i=this.db.prepare(`SELECT memory_session_id FROM sdk_sessions
      WHERE content_session_id = ? AND project = ? AND platform_source = ?`).get(o,e,s);if(i)return i.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(r);if(a?.project===e&&b(a.platform_source)===s)return a.memory_session_id;let d=a?`${r}-${(0,Ye.randomUUID)()}`:r,c=new Date;return this.db.prepare(`
      INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
      VALUES (?, ?, ?, ?, ?, ?, 'active')
    `).run(d,o,e,s,c.toISOString(),c.getTime()),_.info("SESSION","Created manual session",{memorySessionId:d,project:e,platformSource:s}),d}close(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear();try{this.db.close(!0)}catch(e){_.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let t=this.statementCache.get(e);return t||(t=this.db.prepare(e),this.statementCache.set(e,t)),t}importSdkSession(e){let t=b(e.platform_source);if(this.isSessionDeleted(e.content_session_id,t,e.memory_session_id))return{imported:!1,id:0};let s=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(t,e.content_session_id);if(s)return{imported:!1,id:s.id};let r=e.custom_title??null;if(r!==null&&typeof r!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,t,e.user_prompt,r,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return _.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};if(this.isSessionDeleted(null,void 0,e.memory_session_id))return{imported:!1,id:0};let t=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,C(e.request),C(e.investigated),C(e.learned),C(e.completed),C(e.next_steps),C(e.files_read),C(e.files_edited),C(e.notes),e.prompt_number??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};let r=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,C(e.request),C(e.investigated),C(e.learned),C(e.completed),C(e.next_steps),C(e.files_read),C(e.files_edited),C(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null);return re({projects:_s(e)},"importSessionSummary"),{imported:!0,id:r.lastInsertRowid}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return _.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};if(this.isSessionDeleted(null,void 0,e.memory_session_id))return{imported:!1,id:0};let t=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,C(e.text),e.type,C(e.title),C(e.subtitle),C(e.facts),C(e.narrative),C(e.concepts),C(e.files_read),C(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};for(let i of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[i]!=null&&typeof e[i]!="string")throw new TypeError(`Imported ${i} must be a string or null`);let s=e.occurrence_count??1;if(!Number.isSafeInteger(s)||s<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let r=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let a=r.run(e.memory_session_id,e.project,C(e.text),e.type,C(e.title),C(e.subtitle),C(e.facts),C(e.narrative),C(e.concepts),C(e.files_read),C(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,e.merged_into_project??null,e.metadata??null,e.generated_by_model??null,s,e.reinforcement_dates??null,e.last_reinforced??null).lastInsertRowid;bn(this.db,a,e.files_read,e.files_modified);let d=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(a);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(He(e.project,d.platform_source,d.title,Re(d.agent_id,d.agent_type)),a);let c=this.dedupConfig();return c.enabled&&this.maintainDedupOnInsert(e.project,a,d.title,c),a})();return re({projects:_s(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let t=null,s=e.platform_source?b(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let E=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${h}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);E&&E.content_session_id===e.content_session_id&&(!s||b(E.platform_source)===s)&&(t=E.id)}t===null&&(t=this.resolvePromptSessionDbId(e.content_session_id,void 0,s));let r=t===null?s:this.db.prepare("SELECT platform_source FROM sdk_sessions WHERE id = ?").get(t).platform_source;if(this.isSessionDeleted(e.content_session_id,r??null))return{imported:!1,id:0};let o=t!==null?"session_db_id = ?":"content_session_id = ?",i=t??e.content_session_id,a=e.native_prompt_id??null,c=(a===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE ${o} AND native_prompt_id = ?
    `).get(i,a))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE ${o} AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${a===null?"":"AND native_prompt_id IS NULL"}
    `).get(i,e.prompt_number,C(e.prompt_text),e.created_at_epoch);return c?{imported:!1,id:c.id}:{imported:!0,id:this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(t,e.content_session_id,e.prompt_number,C(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null).lastInsertRowid}}};0&&(module.exports={SessionStore,rollupObservationFileLists});
//# sourceMappingURL=SessionStore.js.map
