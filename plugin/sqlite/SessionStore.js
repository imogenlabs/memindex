var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var qo=Object.create;var lt=Object.defineProperty;var Yo=Object.getOwnPropertyDescriptor;var Ko=Object.getOwnPropertyNames;var Vo=Object.getPrototypeOf,Jo=Object.prototype.hasOwnProperty;var f=(r,e,t)=>()=>{if(t)throw t[0];try{return r&&(e=r(r=0)),e}catch(n){throw t=[n],n}};var zo=(r,e)=>{for(var t in e)lt(r,t,{get:e[t],enumerable:!0})},Qn=(r,e,t,n)=>{if(e&&typeof e=="object"||typeof e=="function")for(let s of Ko(e))!Jo.call(r,s)&&s!==t&&lt(r,s,{get:()=>e[s],enumerable:!(n=Yo(e,s))||n.enumerable});return r};var Wt=(r,e,t)=>(t=r!=null?qo(Vo(r)):{},Qn(e||!r||!r.__esModule?lt(t,"default",{value:r,enumerable:!0}):t,r)),Qo=r=>Qn(lt({},"__esModule",{value:!0}),r);function Y(r,e,t="additive",n){for(let s of Zo)s({scope:r,reason:e,kind:t,...n?{changes:n}:{}})}var Zo,Te=f(()=>{"use strict";Zo=new Set});function J(r,e=process.platform,t=(0,Zn.homedir)()){return typeof r!="string"||r.length===0?r:r==="~"?t:r.startsWith("~/")||e==="win32"&&r.startsWith("~\\")?(0,er.join)(t,r.slice(2)):r}var Zn,er,Ne=f(()=>{"use strict";Zn=require("os"),er=require("path")});function ti(r){return(ei??process.stderr.write.bind(process.stderr))(r)}function be(r){ti(r)}var ei,dc,Gt=f(()=>{"use strict";ei=null;dc=Promise.resolve()});function ri(r,e,t=C.renameSync,n=rr){for(let s=0;;s++)try{t(r,e);return}catch(o){if(!n||s>=tr.length||!ni.has(o.code??""))throw o;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,tr[s])}}function Pe(r){return r.replace(/^\uFEFF/,"")}function qt(r){return JSON.parse(Pe(r))}function Re(r){return qt((0,C.readFileSync)(r,"utf-8"))}function si(r){(0,C.existsSync)(r)||(0,C.mkdirSync)(r,{recursive:!0})}function sr(r){try{return(0,C.realpathSync)(r)}catch(e){if(e.code!=="ENOENT")throw e;let t=(0,H.dirname)(r);return t===r?r:(0,H.join)(sr(t),(0,H.basename)(r))}}function oi(r){let e=r,t=new Set;try{for(;(0,C.lstatSync)(e).isSymbolicLink();){let n=(0,H.resolve)(e);if(t.has(n))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});t.add(n);try{return(0,C.realpathSync)(e)}catch(s){if(s.code!=="ENOENT")throw s;let o=s instanceof Error?s:new Error(String(s));be(`memindex: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,C.readlinkSync)(e);e=(0,H.resolve)(sr((0,H.dirname)((0,H.resolve)(e))),i)}}}catch(n){if(n.code!=="ENOENT")throw n}return e}function G(r,e,t={}){ii(r,JSON.stringify(e,null,2)+`
`,t)}function ii(r,e,t={}){let n=oi(r);si((0,H.dirname)(n));let s=(0,H.dirname)(n),o=(0,H.basename)(n),i=(0,H.join)(s,`.${o}.${process.pid}.${(0,nr.randomBytes)(6).toString("hex")}.tmp`),a=Buffer.from(e,"utf-8"),c=t.mode;if(c===void 0)try{c=(0,C.statSync)(n).mode&511}catch{}let l;try{l=c!==void 0?(0,C.openSync)(i,"wx",c):(0,C.openSync)(i,"wx");let d=0;for(;d<a.length;){let u=(0,C.writeSync)(l,a,d,a.length-d);if(u===0)throw new Error(`writeSync stalled at ${d}/${a.length} bytes`);d+=u}if((0,C.fsyncSync)(l),(0,C.closeSync)(l),l=void 0,ri(i,n),!rr){let u;try{u=(0,C.openSync)(s,"r"),(0,C.fsyncSync)(u)}catch(p){let E=p instanceof Error?p:new Error(String(p));be(`memindex: directory fsync failed for ${s}: ${E.message}
`)}finally{if(u!==void 0)try{(0,C.closeSync)(u)}catch{}}}}catch(d){if(l!==void 0)try{(0,C.closeSync)(l)}catch{}try{(0,C.unlinkSync)(i)}catch{}throw d}}var C,nr,H,rr,ni,tr,ne=f(()=>{"use strict";C=require("fs"),nr=require("crypto"),H=require("path");Gt();rr=process.platform==="win32",ni=new Set(["EPERM","EBUSY","EACCES"]),tr=[10,20,40,80,160,320]});function Yt(r){return r.startsWith(dt)||ut.some(e=>r.startsWith(e))}function ci(r=process.env){for(let e of ut)for(let t of Object.keys(r)){if(!t.startsWith(e))continue;let n=dt+t.slice(e.length);r[n]===void 0&&(r[n]=r[t])}}function _t(r){let e=null;for(let t of ut)for(let n of Object.keys(r)){if(!n.startsWith(t))continue;let s=dt+n.slice(t.length);(e??r)[s]===void 0&&(e??={...r},e[s]=r[n])}return e??r}var dt,ai,ut,pt=f(()=>{"use strict";dt="MEMINDEX_",ai="AGENT_MEM_",ut=[ai];ci()});function or(r){let e=r.env;return li(e)&&Object.keys(e).some(Yt)?"nested":"flat"}function Ie(r){return or(r)==="nested"?r.env:r}function ir(r){return or(r)!=="nested"?r:Object.fromEntries(Object.entries(r).filter(([e])=>!Yt(e)))}var li,Et=f(()=>{"use strict";ne();pt();li=r=>r!==null&&typeof r=="object"&&!Array.isArray(r)});function xe(r=process.env,e=(0,cr.homedir)()){if(r.MEMINDEX_DATA_DIR)return J(r.MEMINDEX_DATA_DIR,process.platform,e);let t=(0,Kt.join)(e,".memindex"),n=(0,Kt.join)(t,"settings.json");try{if((0,ar.existsSync)(n)){let s=Re(n);if(s===null||typeof s!="object"||Array.isArray(s))return t;let o=_t(Ie(s));if(typeof o.MEMINDEX_DATA_DIR=="string"&&o.MEMINDEX_DATA_DIR)return J(o.MEMINDEX_DATA_DIR,process.platform,e)}}catch{}return t}var ar,cr,Kt,Vt=f(()=>{"use strict";ar=require("fs"),cr=require("os"),Kt=require("path");ne();pt();Ne();Et()});function di(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,w.dirname)((0,dr.fileURLToPath)(__IMPORT_META_URL__))}function ui(r){let e=process.env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;if(e&&r===e)throw new Error(`A test resolved the real data folder ${r}. Point MEMINDEX_DATA_DIR at a temporary directory (and pass env: process.env to any child process the test starts).`);return r}function Fe(){return ui(xe())}function gt(r){if((0,mt.mkdirSync)(r,{recursive:!0,mode:448}),process.platform!=="win32")try{(0,mt.chmodSync)(r,448)}catch{}}var w,lr,mt,dr,yc,k,_i,pi,Ac,Ei,le,Oe,ft,ur,Xe,K,$=f(()=>{"use strict";w=require("path"),lr=require("os"),mt=require("fs"),dr=require("url");Ne();Vt();Ne();yc=di();k=Fe(),_i=(0,w.join)((0,lr.homedir)(),".claude"),pi=process.env.CLAUDE_CONFIG_DIR||_i,Ac=(0,w.join)(pi,"plugins","marketplaces","memindex"),Ei=(0,w.join)(k,"logs"),le=(0,w.join)(k,"settings.json"),Oe="memindex.db",ft=(0,w.join)(k,Oe),ur=(0,w.join)(k,"observer-sessions"),Xe=(0,w.basename)(ur);K={dataDir:()=>k,workerPid:()=>(0,w.join)(k,"worker.pid"),workerHeartbeat:()=>(0,w.join)(k,"worker-heartbeat.json"),serverPid:()=>(0,w.join)(k,".server-beta.pid"),serverPort:()=>(0,w.join)(k,".server-beta.port"),serverRuntime:()=>(0,w.join)(k,".server-beta.runtime.json"),settings:()=>(0,w.join)(k,"settings.json"),database:()=>(0,w.join)(k,Oe),chroma:()=>(0,w.join)(k,"chroma"),combinedCerts:()=>(0,w.join)(k,"combined_certs.pem"),transcriptsConfig:()=>(0,w.join)(k,"transcript-watch.json"),transcriptsState:()=>(0,w.join)(k,"transcript-watch-state.json"),corpora:()=>(0,w.join)(k,"corpora"),supervisorRegistry:()=>(0,w.join)(k,"supervisor.json"),envFile:()=>(0,w.join)(k,".env"),logsDir:()=>Ei}});function mi(r=process.platform){return r==="win32"?8e3:5e3}function _r(r=process.platform){return ht.SESSION_INIT_HOOK_CAP-mi(r)}function pr(r){return process.platform==="win32"?Math.round(r*ht.WINDOWS_MULTIPLIER):r}var ht,Er=f(()=>{"use strict";ht={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,WINDOWS_MULTIPLIER:1.5}});function Jt(r){return new RegExp(`${r}${pe}`,"gi")}function fi(r){let e=String.raw`(?:(?<=\\[nrt])|\b)`,t=r.regex.source.replace(/(^|\||\(\?:|\(\?<=)\\b/g,`$1${e}`);return{...r,regex:new RegExp(t,r.regex.flags)}}function $e(r){return`(?<=${r}${je}${Ae}[=:]${Ae}${je})`}function Ri(r,e){let t=0;e.lastIndex=0;for(let n of r.matchAll(e))t=n.index+n[0].length;return t}function We(r,e){if(!e.enabled||r.length===0)return{redacted:r,counts:{},oversize:!1};if(r.length>Ni)return _.warn("REDACT","field exceeds the 1M-char redaction cap; replaced by an oversize marker",void 0,{inputLength:r.length}),{redacted:bi,counts:{oversize:1},oversize:!0};let t=new Set(e.disabledBuiltinPatterns??[]),n={},s=r;if(!t.has("cookie")&&/cookie/i.test(r)){let a=!1;try{JSON.parse(r),a=!0}catch{}if(a){let c="<redacted type='cookie'/>",l=mr.find(E=>E.name==="cookie").regex,d=()=>(n.cookie=(n.cookie??0)+1,c),u=[],p=!1;s=r.replace(/"(?:\\.|[^"\\])*"|[{}\[\],]/g,(E,m)=>{if(E==="{"||E==="[")return u.push(E==="["&&(p||u.at(-1)===!0)),p=!1,E;if((E==="}"||E==="]")&&u.pop(),E===","||E==="}"||E==="]")return p=!1,E;let S=JSON.parse(E);if(/^\s*:/.test(r.slice(m+E.length)))return p=/^(?:set-)?cookie$/i.test(S),E;let M=p||u.at(-1)===!0;if(p=!1,M&&S.length>=4)return S===c?E:'"'+d()+'"';l.lastIndex=0;let y=[...S.matchAll(l)];if(y.length===0)return E;let h=[];for(let g=1;g<E.length-1;)h.push(g),g+=E[g]==="\\"?E[g+1]==="u"?6:2:1;h.push(E.length-1);let T=E;for(let g of y.reverse()){let N=h[g.index],R=h[g.index+g[0].length];T=T.slice(0,N)+d()+T.slice(R)}return T})}}let o=[];for(let a of e.customPatterns??[]){if(!a.name||a.name.length===0){_.warn("REDACT","custom pattern skipped: missing name",void 0,{pattern:a});continue}try{o.push({name:a.name,regex:new RegExp(a.regex,"g")})}catch(c){_.warn("REDACT","custom pattern skipped: invalid regex",{name:a.name},c instanceof Error?c:new Error(String(c)))}}let i=[...o,...mr];for(let a of i){if(t.has(a.name))continue;let c=a.endMarker?Ri(s,a.endMarker):s.length;c!==0&&(a.regex.lastIndex=0,s=s.slice(0,c).replace(a.regex,l=>a.name==="generic_token"&&/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(l)?l:(n[a.name]=(n[a.name]??0)+1,`<redacted type='${a.name}'/>`))+s.slice(c))}return e.logMatches&&Object.keys(n).length>0&&_.debug("REDACT","patterns matched",void 0,{counts:n}),{redacted:s,counts:n,oversize:!1}}function Ii(r){if(!r||r.trim()==="")return[];try{let e=JSON.parse(r);return Array.isArray(e)?e.filter(t=>t&&typeof t.name=="string"&&typeof t.regex=="string"):(_.warn("REDACT","MEMINDEX_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}catch(e){return _.warn("REDACT","failed to parse MEMINDEX_REDACT_CUSTOM_PATTERNS as JSON",void 0,e instanceof Error?e:new Error(String(e))),[]}}function hr(r){return{enabled:(r.MEMINDEX_REDACT_ENABLED??B.get("MEMINDEX_REDACT_ENABLED"))==="true",disabledBuiltinPatterns:(r.MEMINDEX_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:Ii(r.MEMINDEX_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:r.MEMINDEX_REDACT_LOG_MATCHES==="true"}}function yi(r){if(!(0,Ge.existsSync)(r))return null;try{return(0,Ge.readFileSync)(r,"utf-8")}catch{return""}}function Ai(r){if(r===null)return!1;try{let e=JSON.parse(Pe(r));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function Di(r,e){return process.env.MEMINDEX_REDACT_ENABLED==="false"?e:(gr||(gr=!0,_.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:r,using:Nt?.enabled?"the last configuration that loaded":"the built-in patterns"})),Nt?.enabled?Nt:Sr)}function bt(r=le){let e=Date.now();if(He&&e-fr<Oi)return He;let t=ye;ye=!0;try{let n=B.loadFromFile(r),s=hr(n),o=yi(r);return Ai(o)?He=Di(r,s):(He=s,Nt=s),fr=e,He}finally{ye=t}}function Tr(r){let e=We(r,Sr).redacted;if(ye)return e;ye=!0;try{let t=(0,Ge.existsSync)(le)?bt():hr(process.env);return We(e,{...t,logMatches:!1}).redacted}finally{ye=!1}}var Ge,Be,pe,Ae,je,St,Tt,zt,gi,hi,Si,Ti,mr,Ni,bi,He,fr,Oi,Nt,gr,ye,Sr,Uc,Pc,Rt=f(()=>{"use strict";Ge=require("fs");L();Ee();$();ne();Be=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,pe=`(?=${Be}{8})${Be}*[A-Za-z]${Be}*`;Ae=String.raw`\s{0,8}`,je=String.raw`\\{0,3}["']?`;St=String.raw`(?:token|secret|api_key)`,Tt=String.raw`\\{0,3}["']`,zt=String.raw`(?<!\\)"`,gi=String.raw`(?:^|[\s?&]|\\[nrt]|${zt})`,hi=String.raw`(?:^|\n|\\n|${zt})[ \t]{0,8}(?:-[ \t]{1,8})?`,Si=String.raw`(?:${Tt})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${zt})`,Ti=new RegExp([`${$e(String.raw`\b\w*_${St}`)}${pe}`,`(?<=${Tt}${St}${Tt}${Ae}:${Ae}${Tt})${pe}`,`(?<=${gi}${St}=${je})${pe}(?!\\(|${Be})`,String.raw`(?<=--(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${je})${pe}`,`(?<=${hi}${St}:[ \\t]{1,8}${je})${pe}(?=${Si})`].join("|"),"gi"),mr=[{name:"url_password",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'\"<>]*:)(?!(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^\s<>@]+>)@)[^\s\/@'\"<>]+(?=@)/gi},{name:"cookie",regex:/(?<=(?:^|[\r\n])[ \t]*(?:[<>][ \t]*)?(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^\r\n<]{4,}|(?<='(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])[^'\r\n<]{4,}|(?<="(?:set-)?cookie[ \t]*:[ \t]*)(?![ \t])(?:\\.|[^"\\\r\n<]){4,}|(?<=\b(?:set-)?cookie\\{0,2}["']?\s*:\s*\\{0,2}["']?)(?![ \t])[^\\\r\n"'`<]{4,}/gi},{name:"aws_access_key",regex:/AKIA[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${$e(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}`,"gi")},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,endMarker:/-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g},{name:"stripe_key",regex:/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g},{name:"google_api_key",regex:/\bAIza[0-9A-Za-z_-]{35}(?!\w)/g},{name:"google_oauth_secret",regex:/\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?![\w-])/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{24,}|hvb\.[\w-]{138,})(?![\w-])/g},{name:"supabase_token",regex:/\bsbp_[a-f0-9]{40}(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+/]{20,}={0,2}_[A-Za-z0-9+/]{43}(?![\w+/]))/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"nvidia_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?![\w-])/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{32,}(?!\w)/g},{name:"gitlab_token",regex:/\bgl(?:pat|ptt|rt|dt|cbt|ft|imt|agent|oas|soat)-[A-Za-z0-9_-]{20,}(?![\w-])/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{34,}(?!\w)/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}(?!\w)/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{40,}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9]{40,}(?![\w-])/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"heroku_token",regex:/\bHRKU-AA[A-Za-z0-9_-]{58}(?![\w-])/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+/]{32,400}={0,2}(?![\w+/=]))/g},{name:"postman_token",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"doppler_token",regex:/\bdp\.(?:pt|st|ct)\.[A-Za-z0-9_-]{43,}(?![\w-])/g},{name:"slack_webhook",regex:/https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9\/_-]{20,}/g},{name:"discord_webhook",regex:/https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{15,}\/[A-Za-z0-9_-]{40,}/g},{name:"stripe_webhook_secret",regex:/\bwhsec_[A-Za-z0-9]{24,}(?!\w)/g},{name:"pypi_token",regex:/\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}(?![\w-])/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}(?!\w)/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}(?!\w)/g},{name:"docker_hub_token",regex:/\bdckr_pat_[A-Za-z0-9_-]{20,}(?![\w-])/g},{name:"aws_temp_access_key",regex:/\bASIA[0-9A-Z]{16}\b/g},{name:"aws_session_token",regex:new RegExp(`${$e(String.raw`\b(?:aws_(?:session|security)_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}`,"gi")},{name:"memindex_worker_secret",regex:/(?<=\bworker-secret=|\bX-Memindex-Secret\s*:\s*)[a-f0-9]{64}(?![a-f0-9])/gi},{name:"memindex_key",regex:new RegExp("\\bmi_[A-Za-z0-9_-]{32,}","g")},{name:"generic_password",regex:Jt($e(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:Ti},{name:"bearer_token",regex:Jt(String.raw`(?<=\bAuthorization\s*:\s*Bearer\s*)`)},{name:"basic_auth",regex:new RegExp(String.raw`(?<=\bAuthorization\s*:\s*Basic\s+)[A-Za-z0-9+/_-]{8,}={0,2}`,"gi")},{name:"cli_flag_secret",regex:new RegExp(String.raw`(?<=(?:^|\s)--(?:auth[-_]?token|access[-_]?token|api[-_]?key|client[-_]?secret|token|password|passwd|secret)(?:=|\s+)["']?)[^\s"'<>$%]{8,}`,"gi")},{name:"bare_secret",regex:Jt($e(String.raw`\b(?:api-key|apikey)`))}].map(fi),Ni=1024*1024,bi="<redacted type='oversize'/>";He=null,fr=0,Oi=5e3,Nt=null,gr=!1,ye=!1,Sr={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1};Uc=new RegExp(`^(${Ae}Bearer${Ae})${pe}`,"i"),Pc=new RegExp(`^${Be}{8,}$`)});function re(r){return r.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function vi(r){return"  "+r.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var x,Nr,Zt,Qt,en,_,L=f(()=>{"use strict";x=require("fs"),Nr=require("path");$();Gt();ne();Et();Rt();Zt=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(Zt||{}),Qt=null;en=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let t=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let n=K.logsDir();(0,x.mkdirSync)(K.dataDir(),{recursive:!0,mode:448}),(0,x.chmodSync)(K.dataDir(),448),(0,x.mkdirSync)(n,{recursive:!0,mode:448}),(0,x.chmodSync)(n,448),this.logFilePath=(0,Nr.join)(n,`memindex-${e}.log`),this.logFd=(0,x.openSync)(this.logFilePath,"a",384),(0,x.chmodSync)(this.logFilePath,384),this.logFileInitialized=!0}catch(n){t&&console.error("[LOGGER] Failed to initialize log file:",n instanceof Error?n.message:String(n)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,x.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,t){if(this.logFd!==null){let n=!1;try{let s=(0,x.fstatSync)(this.logFd),o=(0,x.statSync)(e);n=s.ino===o.ino&&s.dev===o.dev}catch{}n||this.closeLogFd()}this.logFd===null&&(this.logFd=(0,x.openSync)(e,"a",384));try{let n=Buffer.from(t,"utf8");for(;n.length>0;){let s=(0,x.writeSync)(this.logFd,n);if(s<=0)throw new Error("log write accepted 0 bytes");n=n.subarray(s)}}catch(n){throw this.closeLogFd(),n}}getLevel(){if(this.level===null)try{let e=K.settings();if((0,x.existsSync)(e)){let t=Ie(Re(e)),n=(t.MEMINDEX_LOG_LEVEL||t.AGENT_MEM_LOG_LEVEL||"INFO").toString().toUpperCase();this.level=Zt[n]??1}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,t,n=6){let s=new WeakSet,o=(i,a)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let c=i.toJSON,l=typeof c=="function"?c.call(i):i;if(typeof l=="bigint")return`${l}n`;if(l===null||typeof l!="object")return l;if(s.has(l))return"[Circular]";if(a>=n)return Array.isArray(l)?"[Array]":"[Object]";s.add(l);try{if(Array.isArray(l))return l.map(u=>o(u,a+1));let d={};for(let u of Object.keys(l))try{d[u]=o(l[u],a+1)}catch{d[u]="[unreadable]"}return d}finally{s.delete(l)}};try{return JSON.stringify(o(e,0),null,t)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let t=Object.keys(e);return t.length===0?"{}":t.length<=3?this.safeStringify(e):`{${t.length} keys: ${t.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,t){if(!t)return e;let n=t;if(typeof t=="string")try{n=JSON.parse(t)}catch{n=t}if(n===null)return e;if(e==="Bash"&&n.command)return`${e}(${n.command})`;if(n.file_path)return`${e}(${n.file_path})`;if(n.notebook_path)return`${e}(${n.notebook_path})`;if(e==="Glob"&&n.pattern)return`${e}(${n.pattern})`;if(e==="Grep"&&n.pattern)return`${e}(${n.pattern})`;if(n.url)return`${e}(${n.url})`;if(n.query)return`${e}(${n.query})`;if(e==="Task"){if(n.subagent_type)return`${e}(${n.subagent_type})`;if(n.description)return`${e}(${n.description})`}return e==="Skill"&&n.skill?`${e}(${n.skill})`:e==="LSP"&&n.operation?`${e}(${n.operation})`:e}formatTimestamp(e){let t=e.getFullYear(),n=String(e.getMonth()+1).padStart(2,"0"),s=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),c=String(e.getMilliseconds()).padStart(3,"0");return`${t}-${n}-${s} ${o}:${i}:${a}.${c}`}log(e,t,n,s,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),a=Zt[e].padEnd(5),c=t.padEnd(6),l="";s?.correlationId?l=`[${re(String(s.correlationId))}] `:s?.sessionId&&(l=`[session-${re(String(s.sessionId))}] `);let d="";o!=null&&(o instanceof Error?(d=` ${re(o.message)}`,this.getLevel()===0&&o.stack&&(d+=`
${vi(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?d=`
`+this.safeStringify(o,2):d=" "+re(this.formatData(o)));let u="";if(s){let{sessionId:E,memorySessionId:m,correlationId:S,...M}=s;Object.keys(M).length>0&&(u=` {${Object.entries(M).map(([h,T])=>typeof T!="object"||T===null||T instanceof Error||T instanceof Date?`${re(h)}=${re(String(T))}`:`${re(h)}=${re(Array.isArray(T)?this.safeStringify(T):this.formatData(T))}`).join(", ")}}`)}let p=Tr(`[${i}] [${a}] [${c}] ${l}${re(n)}${u}${d}`);if(this.logFilePath)try{this.appendLine(this.logFilePath,p+`
`)}catch(E){let m=E instanceof Error?E:new Error(String(E));be(`[LOGGER] Failed to write to log file: ${m.message}
${m.stack??""}
`)}else be(p+`
`)}debug(e,t,n,s){this.log(0,e,t,n,s)}info(e,t,n,s){this.log(1,e,t,n,s)}warn(e,t,n,s){this.log(2,e,t,n,s)}setErrorSink(e){Qt=e}error(e,t,n,s){this.log(3,e,t,n,s),this.routeErrorToSink(t,n,s)}routeErrorToSink(e,t,n){try{if(!Qt||!(n instanceof Error))return;Qt(n)}catch{}}dataIn(e,t,n,s){this.info(e,`\u2192 ${t}`,n,s)}dataOut(e,t,n,s){this.info(e,`\u2190 ${t}`,n,s)}success(e,t,n,s){this.info(e,`\u2713 ${t}`,n,s)}failure(e,t,n,s){this.error(e,`\u2717 ${t}`,n,s)}},_=new en});function br(r){try{return new URL(r).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var Rr=f(()=>{"use strict";L()});function qe(r){let e=(0,j.resolve)(r),t=[],n=e;for(;;)try{return(0,j.join)(Ir.realpathSync.native(n),...t.reverse())}catch{let s=(0,j.dirname)(n);if(s===n)return e;t.push((0,j.basename)(n)),n=s}}function wi(r,e){let t=qe(e);return r===t||r.startsWith(t.endsWith(j.sep)?t:t+j.sep)}function ki(r,e=(0,se.homedir)()){let t=qe(r),n=qe(e);return(process.platform==="win32"?[(0,se.tmpdir)()]:[(0,se.tmpdir)(),...Mi]).some(o=>qe(o)!==n&&wi(t,o))}function nn(r=process.env,e=(0,se.homedir)()){return r.MEMINDEX_TEST_FORBIDDEN_DATA_DIR?!0:ki(xe(r,e),e)}function Ar(r){return(0,tn.createHash)("sha256").update(j.win32.resolve(r).toLowerCase()).digest().readUInt32BE(0)%Ui}function xi(r=process.platform,e=(0,se.homedir)()){return r==="win32"?yr+Ar(e):38700+(process.getuid?.()??77)%100}function rn(r=process.platform,e=(0,se.homedir)()){return r==="win32"?yr+Pi+Ar(e):38877+(process.getuid?.()??77)%100}function Fi(r){let e=(0,tn.createHash)("sha256").update(qe(r)).digest();return Ci+e.readUInt32BE(0)%Li}function Dr(r=process.env,e=(0,se.homedir)()){return nn(r,e)?Fi(xe(r,e)):xi(process.platform,e)}var tn,Ir,se,j,Ci,Li,Mi,Or,yr,Ui,Pi,vr=f(()=>{"use strict";tn=require("crypto"),Ir=require("fs"),se=require("os"),j=require("path");Vt();Ci=4e4,Li=9e3,Mi=["/tmp","/private/tmp","/var/folders","/private/var/folders"],Or="60";yr=39e3,Ui=500,Pi=500});function Cr(r){return typeof r=="boolean"?String(r):r}function $i(r){let e=process.env.MEMINDEX_ENV_FILE??(0,V.join)((0,V.dirname)(r),".env");try{return(0,oe.existsSync)(e)?!!(0,kr.parseEnv)(Pe((0,oe.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function Bi(r,e){let t=r.MEMINDEX_MODEL;return typeof t!="string"||!Hi.has(t.trim())?!1:(typeof r.MEMINDEX_CLAUDE_AUTH_METHOD=="string"?r.MEMINDEX_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!process.env.ANTHROPIC_BASE_URL&&!$i(e)}function ji(r){let e=r.MEMINDEX_OPENROUTER_MODEL;if(typeof e!="string"||!Xi.has(e.trim()))return!1;let t=typeof r.MEMINDEX_OPENROUTER_BASE_URL=="string"?r.MEMINDEX_OPENROUTER_BASE_URL.trim():"";return t===""||br(t)}function Ur(r,e){return(0,V.join)((0,V.dirname)(r),`.${(0,V.basename)(r)}.${e.markerTag}`)}function sn(r,e){try{(0,oe.writeFileSync)(Ur(r,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var kr,oe,V,Ye,Xi,Hi,Lr,Mr,wr,B,Ee=f(()=>{"use strict";kr=require("util"),oe=require("fs"),V=require("path"),Ye=require("os");Er();ne();Rr();pt();Ne();Et();vr();Xi=new Set(["xiaomi/mimo-v2-flash:free"]);Hi=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]);Lr=18e4,Mr=[{key:"MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-conversation-budget-migrated-v1"},{key:"MEMINDEX_REDACT_ENABLED",legacy:"false",markerTag:"redaction-default-migrated-v1"},{key:"MEMINDEX_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1"},{key:"MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1"}];wr=new Set,B=class{static DEFAULTS={MEMINDEX_MEMORY_SEARCH_HOOK_ENABLED:"true",MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED:"true",MEMINDEX_MEMORY_WATCH_ROOTS:"",MEMINDEX_MODEL:"haiku",MEMINDEX_CONTEXT_OBSERVATIONS:"50",MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES:"false",MEMINDEX_CONTEXT_PROJECTS:"current",MEMINDEX_WORKER_PORT:String(Dr()),MEMINDEX_WORKER_HOST:"127.0.0.1",MEMINDEX_QUEUE_ENGINE:"sqlite",MEMINDEX_REDIS_URL:"",MEMINDEX_REDIS_HOST:"127.0.0.1",MEMINDEX_REDIS_PORT:"6379",MEMINDEX_REDIS_MODE:"external",MEMINDEX_QUEUE_REDIS_PREFIX:`memindex_${process.env.MEMINDEX_WORKER_PORT??String(38700+(process.getuid?.()??77)%100)}`,MEMINDEX_WORKER_HEARTBEAT_STALE_MS:"120000",MEMINDEX_ALLOWED_ORIGINS:"",MEMINDEX_PUBLIC_URL:"",MEMINDEX_API_TIMEOUT_MS:String(pr(ht.API_REQUEST)),MEMINDEX_SESSION_INIT_TIMEOUT_MS:String(_r()),MEMINDEX_IDLE_EXIT_SEC:nn()?Or:"0",MEMINDEX_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",MEMINDEX_SKIP_BASH_PATTERNS:"",MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS:"false",MEMINDEX_SKIP_AGENT_TYPES:"",MEMINDEX_CAPTURE_ADVISOR_CALLS:"false",MEMINDEX_PROVIDER:"claude",MEMINDEX_PROVIDER_BY_SOURCE:"",MEMINDEX_OBSERVER_ENABLED:"true",MEMINDEX_DISABLE_SUMMARY:"false",MEMINDEX_CODEX_MODEL:"",MEMINDEX_CODEX_PATH:"codex",MEMINDEX_CODEX_REASONING_EFFORT:"low",MEMINDEX_CODEX_MAX_CONCURRENT_AGENTS:"2",MEMINDEX_CODEX_OBSERVATION_BATCH_SIZE:"8",MEMINDEX_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",MEMINDEX_CLAUDE_AUTH_METHOD:"subscription",MEMINDEX_GEMINI_API_KEY:"",MEMINDEX_GEMINI_API_KEYS:"",MEMINDEX_GEMINI_MODEL:"gemini-flash-latest",MEMINDEX_GEMINI_RATE_LIMITING_ENABLED:"true",MEMINDEX_OPENROUTER_API_KEY:"",MEMINDEX_OPENROUTER_API_KEYS:"",MEMINDEX_OPENROUTER_MODEL:"cohere/north-mini-code:free",MEMINDEX_OPENROUTER_BASE_URL:"",MEMINDEX_OPENROUTER_TEMPERATURE:"",MEMINDEX_OPENROUTER_SITE_URL:"",MEMINDEX_OPENROUTER_APP_NAME:"memindex",MEMINDEX_OPENROUTER_EXTRA_BODY:"",MEMINDEX_OPENROUTER_REASONING_EFFORT:"",MEMINDEX_OPENAI_COMPAT_PRESET:"",MEMINDEX_OPENAI_COMPAT_API_KEY:"",MEMINDEX_OPENAI_COMPAT_API_KEYS:"",MEMINDEX_OPENAI_COMPAT_BASE_URL:"",MEMINDEX_OPENAI_COMPAT_MODEL:"",MEMINDEX_QUOTA_FALLBACK_PROVIDER:"claude",MEMINDEX_QUOTA_FALLBACK_MODEL:"",MEMINDEX_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",MEMINDEX_QUOTA_THRESHOLD_OVERAGE:"0.95",MEMINDEX_DATA_DIR:(0,V.join)((0,Ye.homedir)(),".memindex"),MEMINDEX_SNAPSHOT_ENABLED:"true",MEMINDEX_SNAPSHOT_INTERVAL_HOURS:"24",MEMINDEX_SNAPSHOT_KEEP:"7",MEMINDEX_LOG_LEVEL:"INFO",MEMINDEX_LOG_RETENTION_DAYS:"30",MEMINDEX_PYTHON_VERSION:"3.13",CLAUDE_CODE_PATH:"",MEMINDEX_CLAUDE_CONFIG_DIR:"",MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR:"",MEMINDEX_MODE:"code",MEMINDEX_CONTEXT_SHOW_READ_TOKENS:"false",MEMINDEX_CONTEXT_SHOW_WORK_TOKENS:"false",MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT:"false",MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT:"true",MEMINDEX_CONTEXT_OBSERVATION_TYPES:"",MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS:"",MEMINDEX_CONTEXT_FULL_COUNT:"0",MEMINDEX_CONTEXT_FULL_FIELD:"narrative",MEMINDEX_CONTEXT_SESSION_COUNT:"10",MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY:"true",MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE:"false",MEMINDEX_CONTEXT_MAIN_AGENT_ONLY:"true",MEMINDEX_BRANCH_MEMORY_ENABLED:"true",MEMINDEX_BRANCH_ACTIVE_DAYS:"14",MEMINDEX_SEND_BRANCH_TO_HOSTING:"true",MEMINDEX_REINFORCE_ALPHA:"0",MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",MEMINDEX_WELCOME_HINT_ENABLED:"true",MEMINDEX_WORK_STATE_ENABLED:"true",MEMINDEX_FILE_READ_GATE_ENABLED:"true",MEMINDEX_ENDLESS_MODE_ENABLED:"true",MEMINDEX_FOLDER_CLAUDEMD_ENABLED:"false",MEMINDEX_FOLDER_USE_LOCAL_MD:"false",MEMINDEX_TRANSCRIPTS_ENABLED:"true",MEMINDEX_TRANSCRIPTS_CONFIG_PATH:(0,V.join)((0,Ye.homedir)(),".memindex","transcript-watch.json"),MEMINDEX_CODEX_TRANSCRIPT_INGESTION:"false",MEMINDEX_CODEX_SUBAGENT_INGESTION:"false",MEMINDEX_MAX_CONCURRENT_AGENTS:"2",MEMINDEX_SKILLS_DISABLED:"",MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS:"100000",MEMINDEX_OBSERVER_CONTEXT_WINDOW:"",MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS:"4096",MEMINDEX_OBSERVE_BARE_PROMPTS:"false",MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD:"3",MEMINDEX_REDACT_ENABLED:"true",MEMINDEX_REDACT_DISABLED_BUILTINS:"",MEMINDEX_REDACT_CUSTOM_PATTERNS:"[]",MEMINDEX_REDACT_LOG_MATCHES:"false",MEMINDEX_EXCLUDED_PROJECTS:"",MEMINDEX_PROJECT_ENVIRONMENTS:"[]",MEMINDEX_FOLDER_MD_EXCLUDE:"[]",MEMINDEX_FOLDER_MD_SKELETON_DENYLIST:"[]",MEMINDEX_SEMANTIC_INJECT:"auto",MEMINDEX_SEMANTIC_INJECT_LIMIT:"5",MEMINDEX_SEMANTIC_INJECT_FORMAT:"narrative",MEMINDEX_TIER_ROUTING_ENABLED:"true",MEMINDEX_TIER_SIMPLE_MODEL:"haiku",MEMINDEX_TIER_SUMMARY_MODEL:"",MEMINDEX_TIER_FAST_MODEL:"haiku",MEMINDEX_TIER_SMART_MODEL:"sonnet",MEMINDEX_CHROMA_ENABLED:"true",MEMINDEX_CHROMA_MODE:"local",MEMINDEX_CHROMA_HOST:"127.0.0.1",MEMINDEX_CHROMA_PORT:"8000",MEMINDEX_CHROMA_SSL:"false",MEMINDEX_CHROMA_API_KEY:"",MEMINDEX_CHROMA_TENANT:"default_tenant",MEMINDEX_CHROMA_DATABASE:"default_database",MEMINDEX_CHROMA_PREWARM_TIMEOUT_MS:"120000",MEMINDEX_CHROMA_MUTATION_TIMEOUT_MS:"600000",MEMINDEX_CHROMA_MAX_PENDING_MUTATIONS:"5000",MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO:"1",MEMINDEX_CHROMA_PROCESS_NICE:"10",MEMINDEX_CHROMA_MEMORY_LIMIT_MB:"2048",MEMINDEX_CHROMA_EMBEDDING_FUNCTION:"default",MEMINDEX_CHROMA_UVX_PATH:"",MEMINDEX_SEARCH_RECENCY_DAYS:"90",MEMINDEX_HOSTING_OFFER:"true",MEMINDEX_CLOUD_SYNC_TOKEN:"",MEMINDEX_CLOUD_SYNC_USER_ID:"",MEMINDEX_CLOUD_SYNC_HUB_URL:"",MEMINDEX_CLOUD_SYNC_DEVICE_ID:"",MEMINDEX_CLOUD_SYNC_DEVICE_NAME:(0,Ye.hostname)(),MEMINDEX_CLOUD_SYNC_WS:"true",MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",MEMINDEX_LLM_TIMEOUT_MS:String(Lr),MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS:String(Lr),MEMINDEX_TV_TOKEN:"",MEMINDEX_AUTH_MODE:"api-key",MEMINDEX_RUNTIME:"worker",MEMINDEX_SERVER_URL:`http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT??String(rn())}`,MEMINDEX_SERVER_API_KEY:"",MEMINDEX_SERVER_PROJECT_ID:"",MEMINDEX_SERVER_BETA_URL:`http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT??String(rn())}`,MEMINDEX_SERVER_BETA_API_KEY:"",MEMINDEX_SERVER_BETA_PROJECT_ID:"",MEMINDEX_JIRA_BASE_URL:"",MEMINDEX_JIRA_EMAIL:"",MEMINDEX_JIRA_API_TOKEN:"",MEMINDEX_DEDUP_ENABLED:"false",MEMINDEX_DEDUP_COSINE_THRESHOLD:"0.80",MEMINDEX_DEDUP_IDF_VETO_DF:"10",MEMINDEX_DEDUP_MIN_SHARED_TOKENS:"2",MEMINDEX_DEDUP_MIN_PROJECT_DOCS:"10",MEMINDEX_DEDUP_MAX_SCAN:"2000",MEMINDEX_DEDUP_MAX_BACKFILL_ROWS:"50000",MEMINDEX_TOOL_USES_RETENTION_DAYS:"0",MEMINDEX_WORKER_AUTOSTART:"true",MEMINDEX_PROJECT_NAME_SOURCE:"path"};static getAllDefaults(){return{...this.DEFAULTS}}static get(e){let t=process.env[e]??this.DEFAULTS[e];return e==="MEMINDEX_WORKER_HOST"?this.normalizeWorkerHost(t):e==="MEMINDEX_DATA_DIR"?J(t):t}static normalizeWorkerHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,t){let n=t?this.applyEnvOverrides(e):e;n.MEMINDEX_WORKER_HOST=this.normalizeWorkerHost(n.MEMINDEX_WORKER_HOST);let s=n.MEMINDEX_DATA_DIR?.trim();return s&&n.MEMINDEX_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.MEMINDEX_TRANSCRIPTS_CONFIG_PATH&&(n.MEMINDEX_TRANSCRIPTS_CONFIG_PATH=(0,V.join)(J(s),"transcript-watch.json")),n}static getInt(e){let t=this.get(e);return parseInt(t,10)}static applyEnvOverrides(e){let t={...e};for(let n of Object.keys(this.DEFAULTS))process.env[n]!==void 0&&(t[n]=process.env[n]);return t}static loadFromFile(e,t=!0,n={}){try{if(!(0,oe.existsSync)(e)){let p=this.getAllDefaults();if(!n.readOnly)try{G(e,p,{mode:384});for(let E of Mr)sn(e,E);console.warn("[SETTINGS] Created settings file with defaults:",e)}catch(E){console.warn("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,E instanceof Error?E.message:String(E))}return this.finalizeSettings(p,t)}let s=(0,oe.readFileSync)(e,"utf-8"),o=qt(s),i=Ie(o),a=i!==o,c=_t(i),l=ir(o),d=a&&Object.keys(l).some(p=>p!=="env");if(a&&!d&&!n.readOnly)try{G(e,c,{mode:384}),console.warn("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(p){console.warn("[SETTINGS] Failed to auto-migrate settings file:",e,p instanceof Error?p.message:String(p))}if(Bi(c,e)){let p=String(c.MEMINDEX_MODEL).trim();if(c={...c,MEMINDEX_MODEL:this.DEFAULTS.MEMINDEX_MODEL},!n.readOnly)try{G(e,d?{...l,env:c}:c,{mode:384}),console.warn(`[SETTINGS] Migrated Claude model off the pinned ${p} to ${this.DEFAULTS.MEMINDEX_MODEL}:`,e)}catch(E){console.warn("[SETTINGS] Failed to migrate the pinned Claude model:",e,E instanceof Error?E.message:String(E))}}if(ji(c)){let p=String(c.MEMINDEX_OPENROUTER_MODEL).trim();if(c={...c,MEMINDEX_OPENROUTER_MODEL:this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL},!n.readOnly)try{G(e,d?{...l,env:c}:c,{mode:384}),console.warn(`[SETTINGS] Migrated OpenRouter model off the retired default ${p} to ${this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL}:`,e)}catch(E){console.warn("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,E instanceof Error?E.message:String(E))}}for(let p of Mr)if(!(0,oe.existsSync)(Ur(e,p))){if(Cr(c[p.key])!==p.legacy){n.readOnly||sn(e,p);continue}if(c={...c,[p.key]:this.DEFAULTS[p.key]},!n.readOnly)try{G(e,d?{...l,env:c}:c,{mode:384}),sn(e,p);let E=p.key.endsWith("_MS")?"ms":"";console.warn(`[SETTINGS] Migrated ${p.key} off the old ${p.legacy}${E} default to ${this.DEFAULTS[p.key]}${E}:`,e)}catch(E){let m=`${p.key}\0${e}`;wr.has(m)||(wr.add(m),console.warn(`[SETTINGS] Failed to migrate ${p.key}; using the new default in memory (reported once per process):`,e,E instanceof Error?E.message:String(E)))}}let u={...this.DEFAULTS};for(let p of Object.keys(this.DEFAULTS))c[p]!==void 0&&(u[p]=Cr(c[p]));return this.finalizeSettings(u,t)}catch(s){console.warn("[SETTINGS] Failed to load settings, using defaults:",e,s instanceof Error?s.message:String(s));let o=this.getAllDefaults();return this.finalizeSettings(o,t)}}}});function an(r,e,t){return(0,on.spawn)(r,e??[],{...t,windowsHide:!0})}var on,Wi,Gi,rl,cn=f(()=>{"use strict";on=require("node:child_process");Wi=new Set([".cmd",".bat"]),Gi=new Set([".exe",".com"]),rl=new Set([...Gi,...Wi])});function Ke(r){let e=(0,U.resolve)(r);try{return(0,ie.lstatSync)(e).isSymbolicLink()?(0,U.join)(Ke((0,U.dirname)(e)),(0,U.basename)(e)):(0,ie.realpathSync)(e)}catch{let t=(0,U.dirname)(e);return t===e?e:(0,U.join)(Ke(t),(0,U.basename)(e))}}function Fr(r){try{return(0,ie.realpathSync)((0,U.resolve)(r))}catch{return Ke(r)}}function qi(r){let e=[];for(let t of[".memindex",".agent-mem"])try{let n=JSON.parse((0,ie.readFileSync)((0,U.join)(r,t,"settings.json"),"utf8").replace(/^\uFEFF/,""));for(let s of[n,n?.env])if(!(!s||typeof s!="object"))for(let o of Xr)typeof s[o]=="string"&&s[o]&&e.push(s[o])}catch{}return e}function Yi(){let r=(0,xr.homedir)(),e=[U.sep,r,(0,U.join)(r,".memindex"),(0,U.join)(r,".agent-mem")];try{e.push(K.dataDir())}catch{}for(let t of Xr){let n=process.env[t];n&&e.push(n)}return e.push(...qi(r).map(t=>J(t))),[...new Set(e.flatMap(t=>[(0,U.resolve)(t),Ke(t),Fr(t)]))]}function Ki(r,e){let t=(0,U.resolve)(r),n=Ke(r);if(!Pr(n,Fr(e)))throw new It(`Refused to remove ${t}: it is not inside ${(0,U.resolve)(e)}.`);for(let s of Yi())for(let o of[t,n])if(o===s||Pr(s,o))throw new It(`Refused to remove ${t}: it is or holds ${s}.`);return t}function ln(r,e){(0,ie.rmSync)(Ki(r,e),{recursive:!0,force:!0})}var ie,xr,U,It,Xr,Pr,dn=f(()=>{"use strict";ie=require("fs"),xr=require("os"),U=require("path");Ne();$();It=class extends Error{};Xr=["MEMINDEX_DATA_DIR","AGENT_MEM_DATA_DIR"];Pr=(r,e)=>r.startsWith(e.endsWith(U.sep)?e:e+U.sep)});function me(r=process.env){let e={};for(let[t,n]of Object.entries(r))if(n!==void 0){if(Qi.has(t)){e[t]=n;continue}Ji.has(t)||Vi.some(s=>t.startsWith(s))||(e[t]=n)}return e}var Vi,Ji,zi,Qi,Ot=f(()=>{"use strict";Vi=["CLAUDECODE_","CLAUDE_CODE_"],Ji=new Set(["CLAUDECODE","CLAUDE_CODE_SESSION","CLAUDE_CODE_ENTRYPOINT","MCP_SESSION_ID"]),zi=new Set(["NODE_USE_ENV_PROXY","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY","http_proxy","https_proxy","all_proxy","no_proxy","npm_config_proxy","npm_config_https_proxy","npm_config_noproxy"]),Qi=new Set(["CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_GIT_BASH_PATH","CLAUDE_CODE_TMPDIR","CLAUDE_CODE_PATH","CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY","CLAUDE_CODE_SKIP_BEDROCK_AUTH","CLAUDE_CODE_SKIP_VERTEX_AUTH","CLAUDE_CODE_SKIP_FOUNDRY_AUTH","ANTHROPIC_BEDROCK_BASE_URL","AWS_REGION","AWS_PROFILE","AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_SESSION_TOKEN","ANTHROPIC_VERTEX_PROJECT_ID","CLOUD_ML_REGION","GOOGLE_APPLICATION_CREDENTIALS",...zi])});function Br(r){return`${un}${r}`}function pn(r,e,t){if(t.status!==0)return null;if(typeof t.stdout!="string")return _.warn("SYSTEM","captureProcessStartToken: start-token probe returned no stdout",{pid:e,source:r,status:t.status}),null;let n=t.stdout.trim();return n.length>0?n:null}function ea(r){_n+=1;let e=(0,yt.spawnSync)("powershell.exe",["-NoProfile","-NonInteractive","-Command",`(Get-CimInstance Win32_Process -Filter "ProcessId=${r}").CreationDate.ToString('yyyyMMddHHmmss.ffffff')`],{encoding:"utf-8",timeout:5e3,windowsHide:!0,env:{...me(process.env),LC_ALL:"C",LANG:"C",TZ:"UTC"}});return pn("powershell-cim",r,e)}function ta(r,e=!1){if(!e){let n=Hr.get(r);if(n&&(r===process.pid||Date.now()-n.capturedAtMs<Zi))return n.token}let t=null;try{t=ea(r)}catch(n){_.debug("SYSTEM","captureProcessStartToken: powershell CIM lookup failed",{pid:r,error:n instanceof Error?n.message:String(n)}),t=null}return(t!==null||r!==process.pid)&&Hr.set(r,{token:t,capturedAtMs:Date.now()}),t}function na(r,e){if(!Number.isInteger(r)||r<=0)return null;if(process.platform==="linux"){_n+=1;try{let t=(0,$r.readFileSync)(`/proc/${r}/stat`,"utf-8"),n=t.lastIndexOf(") ");if(n<0)return null;let o=t.slice(n+2).split(" ")[19];return o&&/^\d+$/.test(o)?o:null}catch(t){return _.debug("SYSTEM","captureProcessStartToken: /proc read failed",{pid:r,error:t instanceof Error?t.message:String(t)}),null}}if(process.platform==="win32")return ta(r,e);_n+=1;try{let t=(0,yt.spawnSync)("ps",["-p",String(r),"-o","lstart="],{encoding:"utf-8",timeout:2e3,env:{...me(process.env),LC_ALL:"C",LANG:"C",TZ:"UTC"}}),n=pn("ps-lstart",r,t);return n===null?null:Br(n)}catch(t){return _.debug("SYSTEM","captureProcessStartToken: ps exec failed",{pid:r,error:t instanceof Error?t.message:String(t)}),null}}function ra(r,e){let t=na(r,!0);if(t===null||!t.startsWith(un)||e.startsWith(un))return t;try{let n=(0,yt.spawnSync)("ps",["-p",String(r),"-o","lstart="],{encoding:"utf-8",timeout:2e3,env:{...me(process.env),LC_ALL:"C",LANG:"C"}});return pn("ps-lstart",r,n)}catch{return null}}function En(r,e){if(e===null)return!0;let t=ra(r,e);return t===null?!0:t===e}var yt,$r,un,Zi,Hr,_n,mn=f(()=>{"use strict";yt=require("child_process"),$r=require("fs");L();Ot();un="utc:";Zi=5e3,Hr=new Map,_n=0});var jr,Wr,El,Gr=f(()=>{"use strict";jr=require("child_process"),Wr=require("util");L();mn();El=(0,Wr.promisify)(jr.execFile)});function oa(r){if(!Number.isInteger(r)||r<0||r===0)return!1;try{return process.kill(r,0),!0}catch(e){if(e instanceof Error){let t=e.code;return t==="EPERM"?!0:(_.debug("SYSTEM","PID check failed",{pid:r,code:t}),!1)}return _.warn("SYSTEM","PID check threw non-Error",{pid:r,error:String(e)}),!1}}function ia(r){if(!r||!oa(r.pid))return!1;if(!r.startToken)return!0;let e=En(r.pid,r.startToken);return e||_.debug("SYSTEM","verifyPidFileOwnership: start-token mismatch (PID reused)",{pid:r.pid,stored:r.startToken}),e}function Yr(r,e=aa){if(!ia(r))return!1;if(r.startToken||e.platform!=="linux")return!0;let t;try{t=e.readCommandLine(r.pid)}catch(s){return _.debug("SYSTEM","Could not read the command line of a token-less worker PID; trusting the live PID",{pid:r.pid,error:s instanceof Error?s.message:String(s)}),!0}let n=t.split("\0").some(s=>qr.default.basename(s)==="worker-service.cjs");return n||_.debug("SYSTEM","Token-less worker PID now belongs to another program (PID reused)",{pid:r.pid}),n}var fn,qr,vl,aa,Cl,Kr=f(()=>{"use strict";cn();fn=require("fs"),qr=Wt(require("path"),1);L();ne();Ot();$();mn();Gr();vl=K.supervisorRegistry();aa={platform:process.platform,readCommandLine:r=>(0,fn.readFileSync)(`/proc/${r}/cmdline`,"utf-8")};Cl=180*1e3});var Vr=f(()=>{"use strict"});var Jr,zr=f(()=>{"use strict";ne();Ee();L();$();Vr();Jr=".chroma-restore-pending"});function Zr(r){let e=r.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'snapshot_sync_recovery'");try{if(!e.get())return null}finally{e.finalize()}let t=r.prepare("SELECT device_id FROM snapshot_sync_recovery WHERE id = 1");try{return t.get()?.device_id??null}finally{t.finalize()}}function es(r){if(Zr(r)!==null)throw new Error("Snapshot cloud recovery is pending. Start MemIndex to recover cloud notes before writing new memories.")}function W(r){let e=r.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}function ve(r,e){r.run(`PRAGMA busy_timeout = ${Qr}`);let t=W(r);if(!(t<=e))throw new Ve(`Your memory database is newer than this MemIndex (schema v${t}, this plugin knows v${e}), so memory is not being saved. Update the plugin: ${da}`)}function ua(r,e,t){ve(r,e),W(r)<t&&r.run(`PRAGMA user_version = ${t}`)}function ts(r,e,t){ve(r,e);let n=t;try{let s=r.prepare("SELECT MAX(version) AS newest FROM schema_versions");try{let o=s.get();o?.newest&&(n=Math.max(t,Math.min(o.newest,e)))}finally{s.finalize()}}catch{}W(r)<n&&r.run(`PRAGMA user_version = ${n}`)}function ns(r,e,t){r.transaction(()=>ua(r,e,t)).immediate()}function _a(r){let e=r.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function De(r,e,t){try{r.run(e)}catch(n){let s=n instanceof Error?n:new Error(String(n));throw _.warn("DB",`Failed to apply SQLite pragma ${t}`,{sql:e},s),n}}function Dt(r,e={}){let{busyTimeoutMs:t=Qr,enableWal:n=!0,enableIncrementalAutoVacuum:s=!0}=e;De(r,`PRAGMA busy_timeout = ${t}`,"busy_timeout"),De(r,"PRAGMA foreign_keys = ON","foreign_keys"),De(r,"PRAGMA synchronous = NORMAL","synchronous"),De(r,`PRAGMA journal_size_limit = ${la}`,"journal_size_limit"),s&&!_a(r)&&De(r,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),n&&De(r,"PRAGMA journal_mode = WAL","journal_mode")}var ca,Qr,la,z,da,At,Ve,Je=f(()=>{"use strict";ca=require("bun:sqlite");L();Qr=5e3,la=4194304,z=72,da="npx memindex@latest update";At=66;Ve=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}}});function pa(r){return r.trim().toLowerCase().replace(/\s+/g,"-")}function O(r){if(!r)return b;let e=pa(r);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":e==="agy"||e==="antigravity"||e.startsWith("antigravity-")?"antigravity-cli":e:b}function rs(r){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...r].sort((t,n)=>{let s=e.indexOf(t),o=e.indexOf(n);return s!==-1||o!==-1?s===-1?1:o===-1?-1:s-o:t.localeCompare(n)})}var b,de=f(()=>{"use strict";b="claude"});function X(r){throw _.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:r}),new Error(`canonical content: ${r}`)}function fe(r,e={}){return typeof r!="string"||!ma.test(r)?X("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(r)>os&&X("decimal value exceeds uint64"),e.positive&&r==="0"&&X("decimal value must be positive"),r)}function Qe(r){let e=fe(r);return BigInt(e)===os&&X("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function fa(r){(r===null||typeof r!="object"||Array.isArray(r))&&X("mutation must be an object");let e=r;if((typeof e.op!="string"||!Ea.has(e.op))&&X("unsupported mutation op"),e.op==="set_title"){let o=ze(e,["fields","op","target"],"set_title"),i=vt(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&X("set_title target requires a session identifier");for(let c of["memory_session_id","content_session_id","platform_source"])i[c]!==void 0&&ue(i[c],c);let a=ze(o.fields,["custom_title"],"set_title.fields");ue(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=ze(e,["fields","op","target"],"set_prompt_session"),i=ze(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");ga(i.origin_device_id),fe(i.origin_local_id);let a=vt(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");ue(a.memory_session_id,"memory_session_id");for(let c of["content_session_id","platform_source","project"])a[c]!==void 0&&ue(a[c],c);return}let t=ze(e,["fields","op","where"],"remap_project"),n=vt(t.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");n.project!==void 0&&ue(n.project,"project"),n.memory_session_id!==void 0&&ue(n.memory_session_id,"memory_session_id"),n.merged_into_project_is_null!==void 0&&n.merged_into_project_is_null!==!0&&X("merged_into_project_is_null may only be true"),Object.keys(n).length===0&&X("remap_project where is empty");let s=vt(t.fields,["merged_into_project","project"],"remap_project.fields");s.project!==void 0&&ue(s.project,"project"),s.merged_into_project!==void 0&&ue(s.merged_into_project,"merged_into_project"),Object.keys(s).length===0&&X("remap_project fields are empty")}function Ct(r){fa(r)}function ga(r){return typeof r!="string"||r.length===0||Buffer.byteLength(r,"utf8")>128?X("origin_device_id must be a non-empty string of at most 128 UTF-8 bytes"):r}function ue(r,e){return typeof r!="string"||r.length===0||r.trim().length===0||Buffer.byteLength(r,"utf8")>ss?X(`${e} must be a non-blank string of at most ${ss} UTF-8 bytes`):r}function ze(r,e,t){if(r===null||typeof r!="object"||Array.isArray(r))return X(`${t} must be an object`);let n=r,s=Object.keys(n).sort(),o=[...e].sort();return(s.length!==o.length||s.some((i,a)=>i!==o[a]))&&X(`${t} must contain exactly: ${o.join(", ")}`),n}function vt(r,e,t){if(r===null||typeof r!="object"||Array.isArray(r))return X(`${t} must be an object`);let n=r,s=new Set(e),o=Object.keys(n).find(i=>!s.has(i));return o&&X(`${t} contains unknown field ${o}`),n}var ss,Ea,ma,os,Ce=f(()=>{"use strict";L();ss=4096,Ea=new Set(["set_title","set_prompt_session","remap_project"]),ma=/^(?:0|[1-9][0-9]*)$/,os=18446744073709551615n});function is(r){r.run(`
    CREATE TABLE IF NOT EXISTS deleted_sessions (
      content_session_id TEXT NOT NULL,
      platform_source TEXT NOT NULL,
      memory_session_id TEXT,
      project TEXT NOT NULL,
      deleted_at_epoch INTEGER NOT NULL,
      reason TEXT NOT NULL,
      PRIMARY KEY (platform_source, content_session_id)
    )
  `),r.run("CREATE INDEX IF NOT EXISTS idx_deleted_sessions_content ON deleted_sessions(content_session_id)"),r.run("CREATE INDEX IF NOT EXISTS idx_deleted_sessions_memory ON deleted_sessions(memory_session_id)"),r.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_sdk_sessions_insert
    BEFORE INSERT ON sdk_sessions
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')) OR (d.memory_session_id IS NOT NULL AND d.memory_session_id = NEW.memory_session_id))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`),r.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_sdk_sessions_update
    BEFORE UPDATE ON sdk_sessions
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')) OR (d.memory_session_id IS NOT NULL AND d.memory_session_id = NEW.memory_session_id))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`),r.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_tool_uses_insert
    BEFORE INSERT ON tool_uses
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`),r.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_tool_uses_update
    BEFORE UPDATE ON tool_uses
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`)}function Lt(r,e,t,n){let s=!!r.prepare(`
    SELECT 1 FROM deleted_sessions
    WHERE (content_session_id = ? AND (? IS NULL OR platform_source = ?))
      OR (memory_session_id IS NOT NULL AND memory_session_id = ?)
    LIMIT 1
  `).get(e,t===null?null:O(t),O(t),n??null);return s&&_.debug("DB","Kept a deleted session deleted",{contentSessionId:e,memorySessionId:n??void 0}),s}var Mt=f(()=>{"use strict";de();L();Ce()});var as=f(()=>{"use strict"});var Ze,gn=f(()=>{"use strict";L();Ze=class extends Error{constructor(t,n=500,s,o){super(t);this.statusCode=n;this.code=s;this.details=o;this.name="AppError"}statusCode;code;details}});var cs=f(()=>{"use strict";L();gn()});function ls(r){if(!r)return[];try{let e=JSON.parse(r);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function hn(r,e,t,n){r.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let s=new Set([...ls(t),...ls(n)]);if(s.size===0)return;let o=r.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}var Sn=f(()=>{"use strict";L()});var ds=f(()=>{"use strict";L()});var ha,Sa,Ta,Na,ba,Nd,bd,_s=f(()=>{"use strict";Mt();as();Te();L();cs();de();Sn();Ce();ds();Rt();ha=["text","title","subtitle","narrative"],Sa=["facts","concepts","metadata"],Ta=["request","investigated","learned","completed","next_steps","notes"],Na=["prompt_text"],ba=["fields"],Nd=[...ha,...Ta,...Na,"custom_title"],bd=[...Sa,...ba]});var ps=f(()=>{"use strict";Ee();$()});var Es=f(()=>{"use strict"});var ms=f(()=>{"use strict"});var Xd,fs=f(()=>{"use strict";$();ps();Es();ms();L();Te();Xd=30*6e4});var Yd,gs=f(()=>{"use strict";$();fs();L();Te();Yd=900*1e3});var hs=f(()=>{"use strict";L();gs();Ce()});function Ss(r,e){r.transaction(()=>{r.exec("CREATE TABLE IF NOT EXISTS snapshot_sync_recovery (id INTEGER PRIMARY KEY CHECK (id = 1), device_id TEXT NOT NULL)"),r.query("INSERT OR REPLACE INTO snapshot_sync_recovery (id, device_id) VALUES (1, ?)").run(e)})()}var Ts=f(()=>{"use strict";dn();L();Je();Mt();Ce();_s();hs()});function et(r=Date.now()){return new Date(r).toISOString().replace(/[:.]/g,"-")}function Ns(r,e){return Number.isFinite(r)&&r>0?r:e}function ya(r){return Object.fromEntries(Is.map(e=>{let t=r.query(`SELECT COUNT(*) AS count FROM ${e}`).get();return[e,t.count]}))}function Tn(r,e){let t=new Le.Database(r,{readonly:!0});try{let n=t.query("PRAGMA integrity_check").all();if(n.length!==1||n[0].integrity_check!=="ok")throw new Error(`Snapshot failed its integrity check: ${r}`);let s=W(t);if(s>z)throw new Error(`Snapshot comes from a newer MemIndex (schema ${s}); this version understands up to ${z}`);let o=ya(t);for(let i of Is)if(e&&o[i]!==e[i])throw new Error(`Snapshot row count differs for ${i}`);return o}finally{t.close()}}function bs(r,e){let t=new Le.Database(r,{readonly:!0});try{t.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL"),t.query("VACUUM INTO ?").run(e),(0,D.chmodSync)(e,384)}finally{t.close()}}function Rs(r=Fe()){(0,D.mkdirSync)(r,{recursive:!0,mode:448});let e=new Le.Database((0,P.join)(r,".snapshot-lifecycle.db"),{create:!0});try{e.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE")}catch{throw e.close(),new Error("A snapshot, restore or worker startup is in progress. Try again when it finishes.")}return()=>e.close()}function Aa(r=Fe(),e=0){(0,D.mkdirSync)(r,{recursive:!0,mode:448});let t=new Le.Database((0,P.join)(r,".worker-database-lifecycle.db"),{create:!0});try{t.exec(`PRAGMA busy_timeout=${e}; BEGIN EXCLUSIVE`)}catch{throw t.close(),new Error("The worker database is still open. Wait for worker shutdown to finish before restoring.")}return()=>t.close()}var Le,D,P,wt,Nn,Is,Ia,Oa,kt,Os=f(()=>{"use strict";Le=require("bun:sqlite"),D=require("fs"),P=require("path"),wt=require("crypto"),Nn=require("url");$();Ee();cn();dn();ne();Kr();zr();Ts();L();Ot();Je();Is=["sdk_sessions","observations","session_summaries","user_prompts"],Ia=/^memindex-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.db$/,Oa=2147483647;kt=class{dataDir;dbPath;directory;enabled;intervalMs;keep;timer=null;stopped=!0;scheduledWork=null;snapshotChild=null;constructor(e={}){this.dataDir=(0,P.resolve)(e.dataDir??Fe()),this.dbPath=(0,P.join)(this.dataDir,Oe),this.directory=(0,P.join)(this.dataDir,"snapshots");let t=B.loadFromFile((0,P.join)(this.dataDir,"settings.json"),!0,{readOnly:!0});this.enabled=e.enabled??t.MEMINDEX_SNAPSHOT_ENABLED!=="false",this.intervalMs=Ns(e.intervalHours??Number(t.MEMINDEX_SNAPSHOT_INTERVAL_HOURS),24)*36e5,this.keep=Math.max(1,Math.floor(Ns(e.keep??Number(t.MEMINDEX_SNAPSHOT_KEEP),7)))}list(){return(0,D.existsSync)(this.directory)?(0,D.readdirSync)(this.directory,{withFileTypes:!0}).flatMap(e=>{let t=Ia.exec(e.name);if(!e.isFile()||!t)return[];let n=t[1].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,"T$1:$2:$3.$4Z");return!Number.isFinite(Date.parse(n))||et(Date.parse(n))!==t[1]?[]:[{path:(0,P.join)(this.directory,e.name),timestamp:n}]}).sort((e,t)=>t.timestamp.localeCompare(e.timestamp)):[]}takeSnapshot(){let e=Rs(this.dataDir);try{return this.saveSnapshot()}finally{e()}}saveSnapshot(){(0,D.mkdirSync)(this.directory,{recursive:!0,mode:448});let e=process.env.MEMINDEX_SNAPSHOT_JOB_ID,t=e&&/^[0-9a-f-]{36}$/.test(e)?e:(0,wt.randomUUID)(),n=(0,P.join)(this.directory,`.snapshot-${t}.partial`);try{bs(this.dbPath,n);let s=Tn(n),o=Date.now();for(;(0,D.existsSync)((0,P.join)(this.directory,`memindex-${et(o)}.db`));)o++;let i=(0,P.join)(this.directory,`memindex-${et(o)}.db`);(0,D.renameSync)(n,i);for(let a of this.list().slice(this.keep))(0,D.unlinkSync)(a.path);return _.info("DB","Memory snapshot saved",{path:i,counts:s}),{path:i,counts:s}}finally{(0,D.existsSync)(n)&&(0,D.unlinkSync)(n)}}assertWorkerStopped(){let e=(0,P.join)(this.dataDir,"worker.pid");if(!(0,D.existsSync)(e))return;let t;try{if(t=JSON.parse((0,D.readFileSync)(e,"utf8")),!Number.isInteger(t?.pid)||t.pid<=0)throw new Error("Invalid worker PID")}catch{throw new Error("Cannot check whether the worker is running. Stop the worker before restoring.")}if(Yr(t))throw new Error("The worker is running. Stop the worker before restoring.")}restore(e){let t=Rs(this.dataDir),n;try{return this.assertWorkerStopped(),n=Aa(this.dataDir,15e3),this.restoreSnapshot(e)}finally{n?.(),t()}}restoreSnapshot(e){this.assertWorkerStopped();let t=e==="latest"?this.list()[0]?.path:(0,P.resolve)(e);if(!t)throw new Error("No local snapshots are available.");if((0,P.resolve)(t)===this.dbPath||!(0,D.lstatSync)(t).isFile())throw new Error("Choose a snapshot file, rather than the current database.");let n=Tn(t);(0,D.mkdirSync)(this.dataDir,{recursive:!0,mode:448});let s=(0,P.join)(this.dataDir,`.restore-${(0,wt.randomUUID)()}.partial`),o=[];try{bs(t,s),Tn(s,n);let i=B.loadFromFile((0,P.join)(this.dataDir,"settings.json"),!0,{readOnly:!0});if(i.MEMINDEX_CLOUD_SYNC_DEVICE_ID||i.MEMINDEX_CLOUD_SYNC_TOKEN){let d=new Le.Database(s);try{Ss(d,i.MEMINDEX_CLOUD_SYNC_DEVICE_ID)}finally{d.close()}}this.assertWorkerStopped(),G((0,P.join)(this.dataDir,Jr),{pending:!0}),G((0,P.join)(this.dataDir,"chroma-sync-state.json"),{});let a=(0,P.join)(this.dataDir,"state","context-cache");(0,D.existsSync)(a)&&ln(a,this.dataDir);let c=null,l=["","-wal","-shm","-journal"];if(l.some(d=>(0,D.existsSync)(this.dbPath+d))){let d=Date.now();for(;l.some(u=>(0,D.existsSync)(`${this.dbPath}.before-restore-${et(d)}${u}`));)d++;c=`${this.dbPath}.before-restore-${et(d)}`;for(let u of l){let p=this.dbPath+u,E=c+u;(0,D.existsSync)(p)&&((0,D.renameSync)(p,E),o.push([p,E]))}}return(0,D.renameSync)(s,this.dbPath),{path:this.dbPath,previousPath:c}}catch(i){for(let[a,c]of o.reverse())(0,D.renameSync)(c,a);throw i}finally{(0,D.existsSync)(s)&&(0,D.unlinkSync)(s)}}start(){!this.enabled||!this.stopped||(this.stopped=!1,this.scheduledWork=this.runScheduled())}async stop(){this.stopped=!0,this.timer&&clearTimeout(this.timer),this.timer=null;let e=this.snapshotChild,t;e&&e.exitCode===null&&e.signalCode===null&&(e.kill("SIGTERM"),t=setTimeout(()=>e.kill("SIGKILL"),1e3),t.unref?.());try{await this.scheduledWork}finally{t&&clearTimeout(t)}}async runScheduled(){if(this.stopped)return;let e=this.intervalMs;try{let t=this.list()[0],n=t?Date.now()-Date.parse(t.timestamp):1/0;n>=this.intervalMs?await this.takeSnapshotInChild():e=this.intervalMs-n}catch(t){this.stopped||_.warn("DB","Memory snapshot failed; the worker will keep running",{},t instanceof Error?t:new Error(String(t)))}this.stopped||(this.timer=setTimeout(()=>{this.scheduledWork=this.runScheduled()},Math.min(e,Oa)),this.timer.unref?.())}takeSnapshotInChild(){let e=(0,Nn.fileURLToPath)(__IMPORT_META_URL__),t=e.endsWith(".ts")?(0,Nn.fileURLToPath)(new URL("../worker-service.ts",__IMPORT_META_URL__)):e,n=/[\\/](?:\$bunfs|~BUN)[\\/]/.test(e),s=(0,wt.randomUUID)(),o=(0,P.join)(this.directory,`.snapshot-${s}.partial`);return new Promise((i,a)=>{let c=an(process.execPath,n?["snapshot"]:[t,"snapshot"],{env:{...me(process.env),MEMINDEX_DATA_DIR:this.dataDir,MEMINDEX_SNAPSHOT_KEEP:String(this.keep),MEMINDEX_SNAPSHOT_JOB_ID:s},stdio:["ignore","ignore","pipe"]});this.snapshotChild=c;let l="";c.stderr?.on("data",d=>{l=(l+String(d)).slice(-4096)}),c.once("error",a),c.once("close",d=>{this.snapshotChild===c&&(this.snapshotChild=null);try{(0,D.existsSync)(o)&&(0,D.unlinkSync)(o)}catch(u){a(u);return}d===0?i():a(new Error(`Snapshot subprocess failed (${d}): ${l.trim()}`))})})}}});function Q(r){let e=r.projects?.length?r.projects:r.project?[r.project]:[];return[...new Set(e.filter(t=>t.trim().length>0))]}function Z(r,e,t){let n=e.map(()=>"?").join(",");return t.includeMerged?{sql:`(${r}.project COLLATE NOCASE IN (${n}) OR ${r}.merged_into_project COLLATE NOCASE IN (${n}))`,params:[...e,...e]}:{sql:`${r}.project COLLATE NOCASE IN (${n})`,params:[...e]}}function Da(r,e){if(e.length===0)return e;let t=e.map(s=>s.toLowerCase());if(t.some(s=>t.some(o=>o.startsWith(`${s}/`))))return e;let n=r.prepare(["sdk_sessions","observations","session_summaries"].map(s=>`SELECT DISTINCT project AS key FROM ${s}
     WHERE project COLLATE NOCASE >= ? AND project COLLATE NOCASE < ?`).join(" UNION "));try{let s=new Set(e);for(let o of e){let i=[`${o}/`,`${o}0`],a=n.all(...i,...i,...i);for(let c of a)s.add(c.key)}return[...s]}finally{n.finalize()}}function bn(r,e){let t=Da(r,Q({projects:e}));return t.length===0?[]:r.transaction(()=>{let n=new Set(t),s=i=>i.replace(/[A-Z]/g,a=>a.toLowerCase()),o=new Set(t.map(s));for(;;){let i=!1;for(let a of va(r,[...n])){n.add(a);let c=s(a);o.has(c)||(o.add(c),i=!0)}if(!i)return[...n]}})()}function va(r,e){let t=e.map((o,i)=>`?${i+1}`).join(","),n=[`SELECT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${t})`,`SELECT project FROM observations WHERE project COLLATE NOCASE IN (${t})`,`SELECT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${t})`,`SELECT project FROM session_summaries WHERE project COLLATE NOCASE IN (${t})`,`SELECT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${t})`,`SELECT candidates.key FROM (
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
      )`],s=r.prepare(n.join(" UNION "));try{return s.all(...e).map(i=>i.key)}finally{s.finalize()}}var Ut=f(()=>{"use strict"});function ee(r,e){if(typeof r=="number")return ys(r,r,e);let t=r.trim(),n=ys(/^\d+$/.test(t)?Number(t):wa(t)?new Date(t).getTime():Number.NaN,r,e);return e==="end"&&Ca.test(t)?n+Ma-1:n}function wa(r){let e=La.exec(r);if(!e)return!0;let[t,n,s]=e.slice(1).map(Number),o=new Date(0);return o.setUTCFullYear(t,n-1,s),o.getUTCFullYear()===t&&o.getUTCMonth()===n-1&&o.getUTCDate()===s}function ys(r,e,t){if(!Number.isFinite(r))throw new Ze(`Invalid date for the ${t} of the range: ${JSON.stringify(e)}. Use an ISO date such as 2025-01-31.`,400,"INVALID_DATE");return r}var Ca,La,Ma,Rn=f(()=>{"use strict";gn();Ca=/^\d{4}-\d{2}-\d{2}$/,La=/^(\d{4})-(\d{2})-(\d{2})/,Ma=1440*60*1e3});function Me(r){return r.some(e=>e.includes("\0"))?JSON.stringify(r):r.join("\0")}var Pt=f(()=>{"use strict"});function On(r){return typeof r=="string"&&r.trim()!==""}function Ds(r,e,t){return(0,In.createHash)("sha256").update(Me([r||"",e||"",t||""])).digest("hex").slice(0,16)}function As(r){if(typeof r!="string")return r??[];try{return JSON.parse(r)}catch{return r}}function xt(r,e){return"details-"+(0,In.createHash)("sha256").update(JSON.stringify([r,e.type,e.subtitle??null,As(e.facts),As(e.concepts)])).digest("hex")}var In,vs=f(()=>{"use strict";In=require("crypto");Pt()});function Cs(r){if(!r)return[];try{let e=JSON.parse(r);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function yn(r=new Date){return r.toISOString().slice(0,10)}function Ls(r,e=new Date,t=10){let n=yn(e);if(r.includes(n))return r;let s=[...r,n];return s.length>t?s.slice(s.length-t):s}var Ms=f(()=>{"use strict"});function ws(r){let e=yn(new Date(r));return{dates:JSON.stringify([e]),lastReinforced:e}}function tt(r,e,t=new Date){let n=r.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!n)return!1;let s=Cs(n.reinforcement_dates),o=Ls(s,t);return o===s?!1:(r.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var ks=f(()=>{"use strict";Ms()});function Ua(r){if(!r.startsWith("mcp__"))return null;let e=r.split("__");if(e.length<3)return null;let t=e[1].toLowerCase();return!t.includes("memindex")&&!t.includes("agent-mem")&&!t.includes("agent_mem")&&!t.includes("mcp-search")&&!t.includes("mcp_search")?null:e.slice(2).join("__")}function An(r){if(!r)return!1;if(r.startsWith("memory_")||r==="mem_search"||r==="get_summaries")return!0;let e=Ua(r);return e!==null&&ka.has(e)}var ka,Dn=f(()=>{"use strict";ka=new Set(["mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","session_start_context","observation_search","observation_context","memory_search","memory_context"])});var Us=f(()=>{"use strict"});function Ps(r,e=Pa){let t=Buffer.byteLength(r,"utf8");if(t<=e)return r;let n=Buffer.allocUnsafe(e),s=n.write(r,"utf8");return`${n.subarray(0,s).toString("utf8")}\u2026[truncated: ${t} bytes]`}function xa(r,e,t){let n=[r||"",e||"",t||""],s=(0,xs.createHash)("sha256");return n.some(o=>o.includes("\0"))?s.update(Me(n)):s.update(n[0]).update("\0").update(n[1]).update("\0").update(n[2]),s.digest("hex").slice(0,16)}function vn(r){r.run(`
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
  `),r.transaction(()=>{let e=r.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'").get(),t=/UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;if(!t.test(e.sql))return;let n=r.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),s=r.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();r.run(e.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(t,"UNIQUE(platform_source, content_session_id, tool_use_id)")),r.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),r.run("DROP TABLE tool_uses"),r.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let o of n)r.run(o.sql);s&&r.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[s.seq])}).immediate(),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)")}function Fs(r){let e=new Set(r.query("PRAGMA table_info(tool_uses)").all().map(t=>t.name));e.has("disposition")||r.run("ALTER TABLE tool_uses ADD COLUMN disposition TEXT"),e.has("disposition_at_epoch")||r.run("ALTER TABLE tool_uses ADD COLUMN disposition_at_epoch INTEGER"),r.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_pending_replay ON tool_uses(disposition, session_db_id) WHERE disposition = 'pending'")}function Xs(r,e){let t=e.toolUseIds.filter(i=>typeof i=="string"&&i.length>0);if(t.length===0||e.from.length===0)return 0;let n=e.from.filter(i=>i!==null),s=[...e.from.includes(null)?["disposition IS NULL"]:[],...n.length>0?[`disposition IN (${n.map(()=>"?").join(",")})`]:[]].join(" OR "),o=r.prepare(`
    UPDATE tool_uses
    SET disposition = ?, disposition_at_epoch = ?
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${t.map(()=>"?").join(",")})
      AND (${s})
      AND (disposition IS NULL OR disposition != 'done')
  `).run(e.to,e.atEpoch??Date.now(),e.contentSessionId,O(e.platformSource),...t,...n);return Number(o.changes??0)}function Hs(r,e){return r.prepare(`
    SELECT session_db_id, content_session_id, COUNT(*) AS pending_count
    FROM tool_uses
    WHERE disposition = 'pending' AND session_db_id IS NOT NULL
    GROUP BY session_db_id, content_session_id
    ORDER BY MIN(created_at_epoch) ASC, session_db_id ASC
    LIMIT ?
  `).all(Math.max(1,Math.floor(e)))}function $s(r,e,t){return r.prepare(`
    SELECT * FROM tool_uses
    WHERE content_session_id = ? AND disposition = 'pending'
      AND (? IS NULL OR session_db_id = ?)
    ORDER BY created_at_epoch ASC, id ASC
  `).all(e,t??null,t??null)}function Bs(r,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||An(e.toolName))return null;let t=e.createdAtEpoch??Date.now(),n=new Date(t).toISOString(),s=xa(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?Ps(e.toolInput):null,i=e.toolResponse!=null?Ps(e.toolResponse):null,a=r.prepare(`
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
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",O(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,s,n,t)[0];return a?a.id:null}function js(r,e){let t=e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0);if(t.length===0)return 0;let n=t.map(()=>"?").join(","),s=r.prepare(`
    UPDATE tool_uses
    SET observation_id = COALESCE(observation_id, ?),
        memory_session_id = CASE WHEN observation_id IS NULL
          THEN COALESCE(?, memory_session_id)
          ELSE COALESCE(memory_session_id, ?)
        END
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${n})
      AND (observation_id IS NULL OR observation_id = ?)
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,O(e.platformSource),...t,e.observationId);return Number(s.changes??0)}function Ws(r){return r?{clause:`COALESCE(NULLIF(platform_source, ''), '${b}') = ?`,param:O(r)}:null}function Gs(r,e,t={}){let n=[],s=[];for(let d of e){if(typeof d=="number"&&Number.isInteger(d)){n.push(d);continue}if(typeof d=="string"&&d.trim().length>0){let u=Number(d);Number.isInteger(u)&&String(u)===d.trim()&&n.push(u),s.push(d.trim())}}if(n.length===0&&s.length===0)return[];let o=[],i=[];n.length>0&&(o.push(`id IN (${n.map(()=>"?").join(",")})`),i.push(...n)),s.length>0&&(o.push(`tool_use_id IN (${s.map(()=>"?").join(",")})`),i.push(...s));let a=[`(${o.join(" OR ")})`];t.project&&(a.push("project COLLATE NOCASE = ?"),i.push(t.project)),t.contentSessionId&&(a.push("content_session_id = ?"),i.push(t.contentSessionId));let c=Ws(t.platformSource);c&&(a.push(c.clause),i.push(c.param));let l=t.limit&&t.limit>0?Math.floor(t.limit):Fa;return r.prepare(`
    SELECT * FROM tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY created_at_epoch DESC
    LIMIT ${l}
  `).all(...i)}function qs(r,e={}){return Ks(r,e,"*")}function Ys(r,e={}){return Ks(r,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function Ks(r,e,t){let n=[],s=[];if(e.project&&(n.push("project COLLATE NOCASE = ?"),s.push(e.project)),e.contentSessionId&&(n.push("content_session_id = ?"),s.push(e.contentSessionId)),e.memorySessionId&&(n.push("memory_session_id = ?"),s.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(n.push("session_db_id = ?"),s.push(e.sessionDbId)),e.toolName){let d=Array.isArray(e.toolName)?e.toolName:[e.toolName];d.length>0&&(n.push(`tool_name IN (${d.map(()=>"?").join(",")})`),s.push(...d))}e.agentId&&(n.push("agent_id = ?"),s.push(e.agentId));let o=Ws(e.platformSource);o&&(n.push(o.clause),s.push(o.param)),typeof e.dateStart=="number"&&(n.push("created_at_epoch >= ?"),s.push(e.dateStart)),typeof e.dateEnd=="number"&&(n.push("created_at_epoch <= ?"),s.push(e.dateEnd));let i=n.length>0?`WHERE ${n.join(" AND ")}`:"",a=e.orderBy==="date_asc"?"ASC":"DESC",c=Math.min(Math.max(Math.floor(e.limit??50),1),500),l=Math.max(Math.floor(e.offset??0),0);return r.prepare(`
    SELECT ${t} FROM tool_uses
    ${i}
    ORDER BY created_at_epoch ${a}, id ${a}
    LIMIT ${c} OFFSET ${l}
  `).all(...s)}function Vs(r,e={}){let t=[],n=[];e.project&&(t.push("project COLLATE NOCASE = ?"),n.push(e.project)),e.contentSessionId&&(t.push("content_session_id = ?"),n.push(e.contentSessionId)),e.agentId&&(t.push("agent_id = ?"),n.push(e.agentId)),typeof e.dateStart=="number"&&(t.push("created_at_epoch >= ?"),n.push(e.dateStart)),typeof e.dateEnd=="number"&&(t.push("created_at_epoch <= ?"),n.push(e.dateEnd));let s=t.length>0?`WHERE ${t.join(" AND ")}`:"";return r.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${s}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...n)}var xs,Pa,Fa,Js=f(()=>{"use strict";xs=require("crypto");Pt();L();de();Dn();Dn();Us();Pa=64*1024;Fa=100});function zs(r,e){let t=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),n=new Set(e.map(t)),s=e.at(-1);return r.map(o=>s&&n.has(t(o.project))?{...o,scope_project:s}:o)}function Qs(r){r.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),r.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)")}function Zs(r,e){let t=e.createdAtEpoch??Date.now(),n=r.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(t).toISOString(),t),s=Number(n.lastInsertRowid);return _.debug("DB","Work state entry appended",{id:s,project:e.project,listName:e.listName}),s}function eo(r,e,t){if(e.length===0)return[];let n=e.map(()=>"?").join(", "),s=t===void 0?"":" AND list_name = ?",o=r.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${n})${s}
    ORDER BY id
  `);try{return o.all(...e,...t===void 0?[]:[t]).map(a=>({...a,fields:JSON.parse(a.fields)}))}finally{o.finalize()}}var to=f(()=>{"use strict";L()});function no(r){return r.error?.name==="ETIMEDOUT"}function Ln(r,e,t=Xa,n=!1){let s=`git -C ${r} ${e.join(" ")}`,o=Date.now();return new Promise(i=>{let a=!1,c=!1,l="",d="",u=m=>{if(a)return;a=!0,clearTimeout(E);let S=Date.now()-o;S>1e3&&_.debug("GIT",`Slow git operation: ${s} took ${S}ms`),i(m)},p=(0,Cn.spawn)("git",["-C",r,...e],{stdio:["ignore","pipe","pipe"],windowsHide:!0}),E=setTimeout(()=>{c=!0,p.kill("SIGTERM"),p.stdout?.destroy(),p.stderr?.destroy();let m=Object.assign(new Error(`git timed out after ${t}ms`),{name:"ETIMEDOUT"});_.warn("GIT",`Git operation failed: ${s}`,{error:m.message,timedOut:!0}),u({status:null,stdout:"",error:m})},t);p.stdout?.setEncoding("utf8"),p.stderr?.setEncoding("utf8"),p.stdout?.on("data",m=>{l+=m}),p.stderr?.on("data",m=>{d+=m}),p.once("error",m=>{_.warn("GIT",`Git operation failed: ${s}`,{error:m.message,timedOut:!1}),u({status:null,stdout:"",error:m})}),p.once("close",(m,S)=>{if(!c){if(m!==0){_.debug("GIT",`Git returned non-zero exit code ${m??S}: ${s}`,{stderr:d.trim()}),u({status:m,stdout:"",error:void 0});return}u({status:m,stdout:n?l.replace(/\n$/,""):l.trim(),error:void 0})}})}).catch(i=>({status:null,stdout:"",error:i instanceof Error?i:new Error(String(i))}))}var Cn,Xa,ro=f(()=>{"use strict";Cn=require("child_process");L();Xa=5e3});function Ba(r){let e=nt.default.resolve(r);for(let t=0;t<$a;t++){let n=nt.default.join(e,".git");if((0,q.existsSync)(n)){try{if((0,q.statSync)(n).isDirectory())return n;let o=(0,q.readFileSync)(n,"utf8").match(/^gitdir:\s*(.+)$/m);if(o)return nt.default.resolve(e,o[1].trim())}catch{return null}return null}let s=nt.default.dirname(e);if(s===e)return null;e=s}return null}function so(r){return Wa.test(r)?null:r}function qa(r){let e=[];for(let t of r.split(`
`).reverse()){let n=t.indexOf("|");if(n===-1)continue;let s=Ga.exec(t.slice(0,n)),o=ja.exec(t.slice(n+1).trim());!s||!o||e.push({atEpochSeconds:Number.parseInt(s[1],10),fromBranch:so(o[1]),toBranch:so(o[2])})}return e.sort((t,n)=>t.atEpochSeconds-n.atEpochSeconds)}function Ya(){return Mn??=Ln(process.cwd(),["--version"],Ha*3).then(r=>(r.error&&no(r)&&(Mn=null),r.status===0&&!r.error)),Mn}async function oo(r){if(!Ba(r)||!await Ya())return null;let e=await Ln(r,["reflog","show","HEAD","--date=unix","--pretty=format:%gd|%gs"],15e3);return e.status!==0||e.error?null:qa(e.stdout)}var q,nt,Ha,$a,ja,Wa,Ga,Mn,io=f(()=>{"use strict";q=require("fs"),nt=Wt(require("path"),1);ro();Ee();$();Ha=1e3,$a=64;ja=/^checkout: moving from (.+) to (.+)$/,Wa=/^[0-9a-f]{7,64}$/;Ga=/@\{(\d+)\}/;Mn=null});var ao=f(()=>{"use strict"});function lo(r){r.query("PRAGMA table_info(observations)").all().some(t=>t.name==="branch")||r.run("ALTER TABLE observations ADD COLUMN branch TEXT"),r.run("CREATE INDEX IF NOT EXISTS idx_observations_project_branch ON observations(project COLLATE NOCASE, branch, created_at_epoch DESC)")}function uo(r){r.run(`
    CREATE TABLE IF NOT EXISTS memory_pins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      observation_id INTEGER NOT NULL,
      branch TEXT,
      why TEXT,
      created_at_epoch INTEGER NOT NULL
    )
  `),r.run("CREATE UNIQUE INDEX IF NOT EXISTS uq_memory_pins_scope ON memory_pins(project COLLATE NOCASE, observation_id, COALESCE(branch, ''))"),r.run("CREATE INDEX IF NOT EXISTS idx_memory_pins_observation ON memory_pins(observation_id)");let e=r.query("PRAGMA table_info(memory_pins)").all();for(let[t,n]of[["repo_id","ALTER TABLE memory_pins ADD COLUMN repo_id TEXT"],["promoted","ALTER TABLE memory_pins ADD COLUMN promoted INTEGER NOT NULL DEFAULT 0"],["orphaned","ALTER TABLE memory_pins ADD COLUMN orphaned INTEGER NOT NULL DEFAULT 0"],["keep_on_branch","ALTER TABLE memory_pins ADD COLUMN keep_on_branch INTEGER NOT NULL DEFAULT 0"]])e.some(s=>s.name===t)||r.run(n);r.run(`
    CREATE TABLE IF NOT EXISTS branch_backfill_checkouts (
      project TEXT NOT NULL COLLATE NOCASE,
      cwd TEXT NOT NULL,
      completed_at_epoch INTEGER NOT NULL,
      tagged INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project, cwd)
    )
  `),Ka(r)}function Ka(r){r.run("CREATE TABLE IF NOT EXISTS pin_generation (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL)"),r.run("INSERT OR IGNORE INTO pin_generation (id, n) VALUES (1, 0)");for(let e of["INSERT","UPDATE","DELETE"])r.run(`CREATE TRIGGER IF NOT EXISTS memory_pins_generation_${e.toLowerCase()} AFTER ${e} ON memory_pins BEGIN UPDATE pin_generation SET n = n + 1 WHERE id = 1; END`)}var co,l_,_o=f(()=>{"use strict";co=require("fs");L();Te();io();Ut();ao();l_={readReflog:oo,directoryExists:co.existsSync,now:Date.now}});function we(r,...e){return typeof r.iterate=="function"?r.iterate(...e):(po||(po=!0,_.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),r.all(...e))}function wn(r,e,t,n){try{let s=Number(n.limit);if(!Number.isInteger(s)||s<0)throw new Error("Page limit must be a non-negative integer");let o=Number(n.offset??0);if(!Number.isInteger(o))throw new Error("Page offset must be an integer");let i=[];if(s===0)return i;let a=Math.max(0,o);for(let c of we(r,...e))if(t(c)){if(a>0){a--;continue}if(i.push(c),i.length===s)break}return i}finally{r.finalize()}}var po,Ft=f(()=>{"use strict";L();po=!1});function kn(r){let e=(r??"").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(e)?e:""}function Xt(r){let e=kn(r);if(!e)return"";let t=(r??"").normalize("NFC").toLowerCase(),n=[],s=0,o=0,i=a=>kn(a).split(" ").filter(Boolean).length;for(let a of t.matchAll(/[$_][\p{L}\p{N}\p{M}_]+|[\p{L}\p{N}\p{M}]+(?:[._/:\\#-]+[\p{L}\p{N}\p{M}]+)+|[\p{L}\p{N}\p{M}]+(?:\+\+|#)/gu))o+=i(t.slice(s,a.index)),n.push([o,a[0]]),o+=i(a[0]),s=a.index+a[0].length;return n.length?JSON.stringify([e,n]):e}function Ht(r,e){let t=Xt(r);if(!t||t!==Xt(e))return!1;let n=s=>{let o=(s??"").normalize("NFC").toLowerCase(),i=[],a=d=>kn(d).split(" ").filter(Boolean).length,c=0,l=0;for(let d of o.matchAll(/[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)){l+=a(o.slice(c,d.index));let u=l;l+=a(d[0]),c=d.index+d[0].length;let p=/^(?:\.+)$|[/\\]\.+$/u.test(d[0])?d[0]:d[0].replace(/\.+$/u,"");(/^\.+$/u.test(p)||/[/\\]/.test(p)||/[\p{L}\p{N}]/u.test(p)&&(/[._@#=<>+~]/.test(p)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(p)||/^[a-z]:$/u.test(p)))&&i.push([u,p])}return i};return JSON.stringify(n(r))===JSON.stringify(n(e))}function ae(r){return(r??"").toLowerCase().trim().split(/\s+/).filter(Boolean)}var Un=f(()=>{"use strict"});function Pn(r,e){return Math.log(1+e/(r+.5))}function Eo(r,e){return t=>Pn(r(t),e)}var mo=f(()=>{"use strict"});function fo(r,e){let t=new Map;for(let n of new Set(r))t.set(n,e(n));return t}function go(r,e,t){let n=fo(r,t),s=fo(e,t),o=0,i=0,a=0;for(let[c,l]of n){i+=l*l;let d=s.get(c);d!==void 0&&(o+=l*d)}for(let[,c]of s)a+=c*c;return i===0||a===0?0:o/Math.sqrt(i*a)}var ho=f(()=>{"use strict"});function So(r,e,t,n){let s=new Set(r),o=new Set(e);for(let i of s)if(!o.has(i)&&t(i)>n)return!0;for(let i of o)if(!s.has(i)&&t(i)>n)return!0;return!1}var To=f(()=>{"use strict"});function xn(r,e,t,n){if(Ht(r,e))return{tier:"exact",method:"exact",score:1};let s=ae(r),o=ae(e),i=n.minSharedTokens??2,a=new Set(o),c=0;for(let d of new Set(s))a.has(d)&&c++;if(c<i)return{tier:"none",method:"none",score:0};let l=go(s,o,t);return l>=n.cosineThreshold&&!So(s,o,t,n.vetoThetaIdf)?{tier:"candidate",method:"idf_cosine",score:l}:{tier:"none",method:"none",score:l}}var No=f(()=>{"use strict";Un();ho();To()});function ke(r,e){return!!r&&!!e}var Fn=f(()=>{"use strict"});function rt(r,e,t,n=!1){let s=Xt(t);if(s==="")return null;let o=O(e),i=n?"subagent":"main";return(0,bo.createHash)("sha256").update(Me([r,o,i,s])).digest("hex").slice(0,32)}function Ro(r,e,t,n){if(t===null)return null;let s=r.prepare("SELECT id, occurrence_count, created_at_epoch, title FROM observations WHERE project = ? AND title_norm_key = ? ORDER BY created_at_epoch ASC, id ASC");try{for(let o of we(s,e,t)){let i=o;if(n===void 0||Ht(n,i.title))return i}return null}finally{s.finalize()}}function Io(r,e,t){let n=[...new Set(ae(t))],s=r.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of n)s.run(e,o);r.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function Oo(r,e){return Pn(r+1,e)}function yo(r,e){return r.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function Ao(r,e,t){let n=yo(r,e),s=t===void 0?r.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):r.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(t)])),o=new Map(s.map(i=>[i.token,i.df]));return{idfFn:Eo(i=>o.get(i)??0,n),docCount:n}}function Do(r){return r.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function vo(r,e,t){return yo(r,e)>=t}function Va(r,e,t=Number.POSITIVE_INFINITY){return r.transaction(()=>{let n=r.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(n>t)return _.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${n} rows exceeds cap ${t} (MEMINDEX_DEDUP_MAX_BACKFILL_ROWS)`),0;let s=r.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=r.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=r.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let c of s){o.run(rt(e,c.platform_source,c.title,ke(c.agent_id,c.agent_type)),c.id);for(let l of new Set(ae(c.title)))a.set(l,(a.get(l)??0)+1)}r.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[c,l]of a)i.run(e,c,l);return r.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,s.length,s.length),s.length}).immediate()}function Ja(r,e,t){let n=Math.trunc(t.maxBackfillRows),s=Number.isSafeInteger(n)&&n<Number.MAX_SAFE_INTEGER?Math.max(0,n)+1:-1,o=r.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,s);if(o.length<2)return 0;if(o.length>t.maxBackfillRows)return _.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${t.maxBackfillRows} rows`),0;let{idfFn:i,docCount:a}=Ao(r,e),c={cosineThreshold:t.cosineThreshold,vetoThetaIdf:Oo(t.idfVetoDf,a),minSharedTokens:t.minSharedTokens},l=o.map(h=>new Set(ae(h.title))),d=new Map;for(let h of l)for(let T of h)d.set(T,(d.get(T)??0)+1);let u=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),p=new Map;l.forEach((h,T)=>{for(let g of h){let N=d.get(g);if(N<2||N>u)continue;let R=p.get(g);R||(R=[],p.set(g,R)),R.push(T)}});let E=Do(r),m=new Date().toISOString(),S=Date.now(),M=0,y=new Map;for(let h=0;h<o.length;h++){y.clear();for(let T of l[h]){let g=p.get(T);if(g)for(let N of g)N>h&&y.set(N,(y.get(N)??0)+1)}for(let[T,g]of y){if(g<t.minSharedTokens)continue;let N=xn(o[h].title,o[T].title,i,c);N.tier==="candidate"&&(M+=E.run(o[T].id,o[h].id,e,N.method,N.score,"pending",m,S).changes)}}return M}function Co(r,e){return r.prepare("SELECT DISTINCT project FROM observations").all().map(n=>n.project).map(n=>{let s=Va(r,n,e.maxBackfillRows),o=Ja(r,n,e);return{project:n,docs:s,candidates:o}})}function Lo(r,e,t,n,s){if(!n)return 0;let o=r.prepare("SELECT id, title FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL ORDER BY created_at_epoch DESC, id DESC LIMIT ?").all(e,t,s.maxScan);if(o.length===0)return 0;let i=new Set(ae(n));for(let m of o)for(let S of ae(m.title))i.add(S);let{idfFn:a,docCount:c}=Ao(r,e,i),l={cosineThreshold:s.cosineThreshold,vetoThetaIdf:Oo(s.idfVetoDf,c),minSharedTokens:s.minSharedTokens};o.length===s.maxScan&&_.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${s.maxScan} for project ${e}; older rows covered by dedup-scan`);let d=Do(r),u=new Date().toISOString(),p=Date.now(),E=0;for(let m of o){let S=xn(n,m.title,a,l);S.tier==="candidate"&&(E+=d.run(t,m.id,e,S.method,S.score,"pending",u,p).changes)}return E}var bo,Mo=f(()=>{"use strict";bo=require("crypto");Pt();Ft();Un();mo();No();L();de();Fn()});function wo(r,e,t,n,s){let o=Date.now()-n,i=s!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",a=s??e;return r.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${b}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${i}
      AND up.prompt_text = ?
      AND up.created_at_epoch >= ?
    ORDER BY up.created_at_epoch DESC
    LIMIT 1
  `).get(a,t,o)??void 0}var ko=f(()=>{"use strict";de()});function Qa(r){let e=Object.fromEntries(Fo.map(d=>[d,0])),t=r.length,n=new Int32Array(t+1);n[t]=t;for(let d=t-1;d>=0;d--)n[d]=r.charCodeAt(d)===62?d:n[d+1];let s=new Map,o=[],i=0,a=0;for(;a<t;){if(r.charCodeAt(a)!==60){a+=1;continue}Po.lastIndex=a;let d=Po.exec(r);if(d){let p=d[1],E=s.get(p),m=E&&E.head<E.items.length?E.items[E.head]:void 0;m&&a>=m.attrEnd&&(E.head+=1,o.push([m.start,a+d[0].length]),e[p]+=1,i+=1),a+=d[0].length;continue}Uo.lastIndex=a;let u=Uo.exec(r);if(u&&za.has(u[1])){let p=u[1],E=a+u[0].length,m={start:a,attrEnd:n[E]},S=s.get(p);S?S.items.push(m):s.set(p,{items:[m],head:0}),a=E;continue}a+=1}o.sort((d,u)=>d[0]-u[0]);let c="",l=0;for(let[d,u]of o)d>l&&(c+=r.slice(l,d)),u>l&&(l=u);return c+=r.slice(l),{text:c,counts:e,total:i}}function Za(r,e={}){let{text:t,counts:n,total:s}=Qa(r);return s>xo&&_.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:s,maxAllowed:xo,contentLength:r.length}),{stripped:e.redact===!1?t.trim():We(t.trim(),bt()).redacted,counts:n}}function $t(r){return Za(r).stripped}var Fo,za,Uo,Po,xo,ec,U_,P_,Xn=f(()=>{"use strict";L();Rt();Fo=["private","memindex-context","agent-mem-context","system_instruction","system-instruction","persisted-output","system-reminder"],za=new Set(Fo),Uo=/<([A-Za-z_][A-Za-z0-9_-]*)/y,Po=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;xo=100;ec=["task-notification"],U_=new RegExp(`^\\s*<(${ec.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),P_=256*1024});function st(r){let e=$t(r).trim();return e.length<=Hn?e:(_.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:Hn}),`${e.slice(0,Hn-1)}\u2026`)}var Hn,$n,Xo=f(()=>{"use strict";Xn();L();Hn=4e3,$n="[media prompt]"});function ge(r){return r.replace(/\\/g,"/").replace(/\/+/g,"/").replace(/\/+$/,"").replace(/^\.\//,"")}function Bn(r,e){let t=ge(r),n=ge(e);if(t.startsWith(n+"/"))return!t.slice(n.length+1).includes("/");let s=n.split("/"),o=t.split("/");if(o.length<2)return n===""||n===".";let i=o.slice(0,-1).join("/"),a=o[o.length-1],c=/^([A-Za-z]:)?\//;if(!c.test(n)&&c.test(t)&&n!==""&&i.endsWith("/"+n))return a!=="";if(n.endsWith("/"+i)||n===i)return!a.includes("/");for(let l=0;l<s.length;l++)if(s.slice(l).join("/")===i)return!0;return!1}var Ho=f(()=>{"use strict"});var Gn,jn,Wn,$o,Bo,ot,it,jo,Wo=f(()=>{"use strict";Gn=require("bun:sqlite");$();L();Ho();de();Rn();Je();Ut();Ft();jn="\\p{Script=Han}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",Wn="unicode61",$o=["observations_ai","observations_ad","observations_au"],Bo=["session_summaries_ai","session_summaries_ad","session_summaries_au"],ot=`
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
`,it=`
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
`,jo=class r{db;constructor(e=ft,t={}){e instanceof Gn.Database?this.db=e:(gt(k),this.db=new Gn.Database(e)),ve(this.db,z),t.readOnly||Dt(this.db),this._fts5Available=this.isFts5Available(),t.readOnly||this.ensureFTSTables()}_fts5Available;ensureFTSTables(){let e=this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all(),t=e.some(o=>o.name==="observations_fts"),n=e.some(o=>o.name==="session_summaries_fts");if(t&&n&&this.hasAllFtsTriggers($o)&&this.hasAllFtsTriggers(Bo))return;if(!this.isFts5Available()){_.warn("DB","FTS5 not available on this platform \u2014 skipping FTS table creation (search uses ChromaDB)");return}let s=t&&n;_.info("DB",s?"Converging FTS5 indexes and recreating missing sync triggers":"Creating FTS5 tables");try{this.db.transaction(()=>{ts(this.db,z,At);let o=this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all(),i=!o.some(d=>d.name==="observations_fts"),a=!o.some(d=>d.name==="session_summaries_fts"),c=!i&&!this.hasAllFtsTriggers($o),l=!a&&!this.hasAllFtsTriggers(Bo);this.createFTSTablesAndTriggers(i,a),c&&(this.rebuildFtsIndex("observations_fts"),this.db.run(ot)),l&&(this.rebuildFtsIndex("session_summaries_fts"),this.db.run(it))}).immediate(),_.info("DB",s?"FTS5 indexes converged and sync triggers recreated":"FTS5 tables created successfully")}catch(o){if(o instanceof Ve)throw o;this._fts5Available=!1,_.warn("DB","FTS5 table creation failed \u2014 search will use ChromaDB and LIKE queries",{},o instanceof Error?o:void 0)}}hasAllFtsTriggers(e){let t=e.map(()=>"?").join(", ");return this.db.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND name IN (${t})`).all(...e).length===e.length}rebuildFtsIndex(e){this.db.run(`INSERT INTO ${e}(${e}) VALUES('rebuild')`)}isFts5Available(){try{return this.db.run("CREATE VIRTUAL TABLE temp._fts5_probe USING fts5(test_column)"),this.db.run("DROP TABLE temp._fts5_probe"),!0}catch(e){return _.debug("DB","FTS5 probe failed \u2014 FTS5 unavailable on this platform",void 0,e instanceof Error?e:new Error(String(e))),!1}}canReadFtsIndex(e){try{return this.db.prepare(`SELECT rowid FROM ${e} WHERE ${e} MATCH ? LIMIT 0`).all('"fts_read_probe"'),!0}catch{return!1}}createFTSTablesAndTriggers(e,t){e&&(this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
          title,
          subtitle,
          narrative,
          text,
          facts,
          concepts,
          content='observations',
          content_rowid='id',
          tokenize='${Wn}'
        );
      `),this.db.run(`
        INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
        SELECT id, title, subtitle, narrative, text, facts, concepts
        FROM observations;
      `),this.db.run(ot)),t&&(this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS session_summaries_fts USING fts5(
          request,
          investigated,
          learned,
          completed,
          next_steps,
          notes,
          content='session_summaries',
          content_rowid='id',
          tokenize='${Wn}'
        );
      `),this.db.run(`
        INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
        SELECT id, request, investigated, learned, completed, next_steps, notes
        FROM session_summaries;
      `),this.db.run(it))}buildFilterClause(e,t,n="o"){let s=[],o=Q(e);if(o.length>0){let i=Z(n,o,{includeMerged:!0});s.push(i.sql),t.push(...i.params)}if(e.platformSource&&(s.push(`COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = ${n}.memory_session_id), ''), '${b}') = ?`),t.push(O(e.platformSource))),e.type)if(Array.isArray(e.type)){let i=e.type.map(()=>"?").join(",");s.push(`${n}.type IN (${i})`),t.push(...e.type)}else s.push(`${n}.type = ?`),t.push(e.type);if(e.dateRange){let{start:i,end:a}=e.dateRange;i!=null&&i!==""&&(s.push(`${n}.created_at_epoch >= ?`),t.push(ee(i,"start"))),a!=null&&a!==""&&(s.push(`${n}.created_at_epoch <= ?`),t.push(ee(a,"end")))}if(e.concepts){let i=Array.isArray(e.concepts)?e.concepts:[e.concepts],a=`${n}.concepts`,c=`CASE WHEN json_valid(${a}) THEN CASE
        WHEN json_type(${a}) = 'array' THEN ${a}
        WHEN json_type(${a}) = 'text' THEN json_array(json_extract(${a}, '$'))
        ELSE json_array(${a}) END ELSE json_array(${a}) END`,l=i.map(()=>`EXISTS (SELECT 1 FROM json_each(${c}) WHERE type = 'text' AND value = ?)`);l.length>0&&(s.push(`(${l.join(" OR ")})`),t.push(...i))}if(e.files){let i=Array.isArray(e.files)?e.files:[e.files],a=n==="s"?"files_edited":"files_modified",c=i.map(()=>`(
          EXISTS (SELECT 1 FROM json_each(${r.fileArrayJson(`${n}.files_read`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
          OR EXISTS (SELECT 1 FROM json_each(${r.fileArrayJson(`${n}.${a}`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
        )`);c.length>0&&(s.push(`(${c.join(" OR ")})`),i.forEach(l=>{let d=l.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");t.push(`%${d}%`,`%${d}%`)}))}return s.length>0?s.join(" AND "):""}static UNSEGMENTED_SCRIPT=new RegExp(`[${jn}]`,"u");static UNSEGMENTED_RUN=new RegExp(`[${jn}]+|[^\\s${jn}]+`,"gu");static MAX_SUBSTRING_TERMS=500;static buildSubstringClause(e,t){let n=new Set;for(let a of e.matchAll(r.UNSEGMENTED_RUN))if(n.add(a[0]),n.size>=r.MAX_SUBSTRING_TERMS)break;let s=[...n];s.length===0&&s.push(e);let o=[];return{clause:`(${s.map(a=>{let c=`%${a.replace(/[\\%_]/g,"\\$&")}%`;for(let l=0;l<t.length;l+=1)o.push(c);return`(${t.map(l=>`${l} LIKE ? ESCAPE '\\'`).join(" OR ")})`}).join(" AND ")})`,params:o}}static MIN_ANY_TERM_TOKENS=3;static buildFTSMatchQuery(e){let t=(e.match(/\S+/g)??[]).filter(n=>/[\p{L}\p{N}]/u.test(n));return t.length===0?`"${e.replace(/"/g,'""')}"`:t.map(n=>`"${n.replace(/"/g,'""')}"`).join(" AND ")}vocabLookups=new Map;buildFTSAnyTermQuery(e,t){let n=(e.match(/\S+/g)??[]).filter(l=>/[\p{L}\p{N}]/u.test(l));if(n.length<r.MIN_ANY_TERM_TOKENS)return null;let s=new Set,o=n.filter(l=>{let d=l.toLowerCase();return s.has(d)?!1:(s.add(d),!0)}),i=this.termDocFrequency(t),a=[...e].length,c;if(!i)c=o.slice(0,40);else if(a<600){let l=a<200?40:60,d=Math.max(i.total*.3,2),u=o.map(m=>{let S=m.match(/[\p{L}\p{N}]+/gu)??[];return{token:m,rows:S.length?Math.min(...S.map(M=>i.rows(M.toLowerCase().normalize("NFD").replace(new RegExp("\\p{Mn}","gu"),"")))):0}}),p=u.filter(m=>m.rows<d);p.length>l&&p.sort((m,S)=>m.rows-S.rows);let E=p.slice(0,l);if(c=E.map(m=>m.token),!E.some(m=>m.rows>0)){let m=0;for(let{token:S,rows:M}of u.filter(y=>y.rows>=d).sort((y,h)=>y.rows-h.rows)){if(c.length===l)break;let y=/[^\x00-\x7F]/.test(S)?i.total:M;m+y>1024||(c.push(S),m+=y)}}}else{let l=Math.max(i.total*.02,2),d=this.indexedQueryWords(e);if(c=d===null?o.slice(0,40):[],d!==null){let u=new Set(d.filter(p=>[...p].length>=3));for(let p of u){let E=i.rows(p);if(E>0&&E<l&&(c.push(p),c.length===40))break}}}return c.length===0?null:c.map(l=>`"${l.replace(/"/g,'""')}"`).join(" OR ")}termDocFrequency(e){if(!this.vocabLookups.has(e)){let n=null;try{this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.${e}_vocab USING fts5vocab(main, '${e}', 'row')`),n=this.db.prepare(`SELECT doc FROM temp.${e}_vocab WHERE term = ?`)}catch(s){_.debug("DB","FTS vocabulary unavailable; capping fallback terms without frequencies",{ftsTable:e},s instanceof Error?s:void 0)}this.vocabLookups.set(e,n)}let t=this.vocabLookups.get(e);if(!t)return null;try{let n=e==="observations_fts"?"observations":"session_summaries",s=this.db.prepare(`SELECT count(*) AS n FROM ${n}`).get().n,o=new Map;return{total:s,rows:i=>{let a=o.get(i);return a===void 0&&(a=t.get(i)?.doc??0,o.set(i,a)),a}}}catch(n){return _.debug("DB","FTS vocabulary lookup failed; capping fallback terms without frequencies",{ftsTable:e},n instanceof Error?n:void 0),this.vocabLookups.set(e,null),null}}queryWordReader;indexedQueryWords(e){try{this.queryWordReader===void 0&&(this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words
          USING fts5(text, content='', tokenize='${Wn}')`),this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words_vocab
          USING fts5vocab(temp, '_any_term_words', 'instance')`),this.queryWordReader={clear:this.db.prepare("INSERT INTO temp._any_term_words(_any_term_words) VALUES ('delete-all')"),insert:this.db.prepare("INSERT INTO temp._any_term_words(rowid, text) VALUES (1, ?)"),read:this.db.prepare("SELECT term FROM temp._any_term_words_vocab ORDER BY offset")});let t=this.queryWordReader;return t?this.db.transaction(()=>{t.insert.run(e);let n=t.read.all().map(s=>s.term);return t.clear.run(),n})():null}catch(t){return this.queryWordReader=null,_.debug("DB","FTS5 query tokenizer unavailable; any-term queries are capped without frequencies",{},t instanceof Error?t:void 0),null}}buildOrderClause(e="relevance",t=!0,n="observations_fts"){switch(e){case"relevance":return t?`ORDER BY ${n}.rank ASC`:"ORDER BY o.created_at_epoch DESC";case"date_desc":return"ORDER BY o.created_at_epoch DESC, o.id DESC";case"date_asc":return"ORDER BY o.created_at_epoch ASC, o.id ASC";default:return"ORDER BY o.created_at_epoch DESC"}}searchObservationsBySubstring(e,t,n,s,o){let i=r.buildSubstringClause(e,["o.title","o.subtitle","o.narrative","o.text","o.facts","o.concepts"]),a=[],c=this.buildFilterClause(t,a,"o"),l=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${i.clause}
      ${c?"AND "+c:""}
      ${this.buildOrderClause(n,!1)}
      LIMIT ? OFFSET ?
    `;return this.db.prepare(l).all(...i.params,...a,s,o)}searchSessionsBySubstring(e,t,n,s,o){let i=r.buildSubstringClause(e,["s.request","s.investigated","s.learned","s.completed","s.next_steps","s.notes"]),a={...t};delete a.type;let c=[],l=this.buildFilterClause(a,c,"s"),d=n==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":"ORDER BY s.created_at_epoch DESC, s.id DESC",u=`
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${i.clause}
      ${l?"AND "+l:""}
      ${d}
      LIMIT ? OFFSET ?
    `;return this.db.prepare(u).all(...i.params,...c,s,o)}searchObservations(e,t={}){let n=[],{limit:s=50,offset:o=0,orderBy:i="relevance",...a}=t;if(!e){let c=this.buildFilterClause(a,n,"o");if(!c)return[];let l=this.buildOrderClause(i,!1),d=`
        SELECT o.*, o.discovery_tokens
        FROM observations o
        WHERE ${c}
        ${l}
        LIMIT ? OFFSET ?
      `;return n.push(s,o),this.db.prepare(d).all(...n)}if(r.UNSEGMENTED_SCRIPT.test(e))return this.searchObservationsBySubstring(e,a,i,s,o);if(this._fts5Available||this.canReadFtsIndex("observations_fts")){let c=this.buildFilterClause(a,n,"o"),l=this.buildOrderClause(i,!0,"observations_fts"),d=`
        SELECT o.*, o.discovery_tokens
        FROM observations o
        JOIN observations_fts ON observations_fts.rowid = o.id
        WHERE observations_fts MATCH ?
        ${c?"AND "+c:""}
        ${l}
        LIMIT ? OFFSET ?
      `;n.unshift(r.buildFTSMatchQuery(e));let u;try{u=this.db.prepare(d).all(...n,s,o)}catch(E){throw _.warn("DB","FTS5 observation search failed",{},E instanceof Error?E:void 0),E}if(u.length>0||o>0&&this.db.prepare(d).all(...n,1,0).length>0)return u;let p=this.searchObservationsBySubstring(e,a,i,s,o);return p.length>0||o>0&&this.searchObservationsBySubstring(e,a,i,1,0).length>0?p:this.searchFtsAnyTerm(d,e,n,s,o,"observations_fts")??p}return this.searchObservationsBySubstring(e,a,i,s,o)}searchSessions(e,t={}){let n=[],{limit:s=50,offset:o=0,orderBy:i="relevance",...a}=t;if(!e){let c={...a};delete c.type;let l=this.buildFilterClause(c,n,"s");if(!l)return[];let u=`
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        WHERE ${l}
        ${i==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":"ORDER BY s.created_at_epoch DESC, s.id DESC"}
        LIMIT ? OFFSET ?
      `;return n.push(s,o),this.db.prepare(u).all(...n)}if(r.UNSEGMENTED_SCRIPT.test(e))return this.searchSessionsBySubstring(e,a,i,s,o);if(this._fts5Available||this.canReadFtsIndex("session_summaries_fts")){let c={...a};delete c.type;let l=this.buildFilterClause(c,n,"s"),d=i==="date_asc"?"ORDER BY s.created_at_epoch ASC, s.id ASC":i==="date_desc"?"ORDER BY s.created_at_epoch DESC, s.id DESC":"ORDER BY session_summaries_fts.rank ASC",u=`
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        JOIN session_summaries_fts ON session_summaries_fts.rowid = s.id
        WHERE session_summaries_fts MATCH ?
        ${l?"AND "+l:""}
        ${d}
        LIMIT ? OFFSET ?
      `;n.unshift(r.buildFTSMatchQuery(e));let p;try{p=this.db.prepare(u).all(...n,s,o)}catch(m){throw _.warn("DB","FTS5 session search failed",{},m instanceof Error?m:void 0),m}if(p.length>0||o>0&&this.db.prepare(u).all(...n,1,0).length>0)return p;let E=this.searchSessionsBySubstring(e,a,i,s,o);return E.length>0||o>0&&this.searchSessionsBySubstring(e,a,i,1,0).length>0?E:this.searchFtsAnyTerm(u,e,n,s,o,"session_summaries_fts")??E}return this.searchSessionsBySubstring(e,a,i,s,o)}searchFtsAnyTerm(e,t,n,s,o,i){let a=this.buildFTSAnyTermQuery(t,i);if(!a)return null;let c=[a,...n.slice(1)],l=this.db.prepare(e).all(...c,s,o);return l.length>0||o>0&&this.db.prepare(e).all(...c,1,0).length>0?l:null}findByConcept(e,t={}){let n=[],{limit:s=50,offset:o=0,orderBy:i="date_desc",...a}=t,c={...a,concepts:e},l=this.buildFilterClause(c,n,"o"),d=this.buildOrderClause(i,!1),u=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${l}
      ${d}
      LIMIT ? OFFSET ?
    `;return n.push(s,o),this.db.prepare(u).all(...n)}hasDirectChildFile(e,t){let n=s=>{if(!s)return!1;try{let o=JSON.parse(s);if(Array.isArray(o))return o.some(i=>typeof i=="string"&&Bn(i,t))}catch(o){_.debug("DB",`Failed to parse files JSON for observation ${e.id}`,void 0,o instanceof Error?o:void 0)}return!1};return n(e.files_modified)||n(e.files_read)}hasDirectChildFileSession(e,t){let n=s=>{if(!s)return!1;try{let o=JSON.parse(s);if(Array.isArray(o))return o.some(i=>typeof i=="string"&&Bn(i,t))}catch(o){_.debug("DB",`Failed to parse files JSON for session summary ${e.id}`,void 0,o instanceof Error?o:void 0)}return!1};return n(e.files_read)||n(e.files_edited)}static filePathPatterns(e,t){if(t&&ge(e)===".")return["%"];let n=c=>c.replace(/[\\%_]/g,"\\$&"),s=[e,ge(e),ge(e).replaceAll("/","\\")],o=[...new Set(s)].map(c=>`%${n(c)}%`);if(!t||!/^([A-Za-z]:)?[\\/]/.test(e))return o;let i=ge(e).split("/").filter(c=>c.length>0),a=/^[A-Za-z]:$/.test(i[0]??"")?1:0;for(let c=a;c<i.length;c+=1){let l=i.slice(c);for(let d of["/","\\"]){let u=l.join(d)+d;o.push(`${n(u)}%`,`${n("."+d+u)}%`)}}return o}static fileArrayJson(e){return`CASE WHEN json_valid(${e}) THEN CASE WHEN json_type(${e}) = 'array' THEN ${e} ELSE '[]' END ELSE '[]' END`}static jsonArrayLikeClause(e,t){let n=Array.from({length:t},()=>"type = 'text' AND value LIKE ? ESCAPE '\\'").join(" OR ");return`(${e.map(s=>`EXISTS (SELECT 1 FROM json_each(${r.fileArrayJson(s)}) WHERE ${n})`).join(" OR ")})`}findByFile(e,t={}){let n=[],{limit:s=50,offset:o=0,orderBy:i="date_desc",isFolder:a=!1,...c}=t;delete c.files;let l=a?"":"LIMIT ? OFFSET ?",d=r.filePathPatterns(e,a),u=this.buildFilterClause(c,n,"o");n.push(...d,...d);let p=[u,r.jsonArrayLikeClause(["o.files_read","o.files_modified"],d.length)].filter(Boolean).join(" AND "),E=`${this.buildOrderClause(i,!1)}, o.id ${i==="date_asc"?"ASC":"DESC"}`,m=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${p}
      ${E}
      ${l}
    `;a||n.push(s,o);let S=this.db.prepare(m),M=a?wn(S,n,I=>this.hasDirectChildFile(I,e),{limit:s,offset:o}):S.all(...n),y=[],h={...c};delete h.type;let T=[],g=Q(h);if(g.length>0){let I=Z("s",g,{includeMerged:!0});T.push(I.sql),y.push(...I.params)}if(h.platformSource&&(T.push(`COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = s.memory_session_id), ''), '${b}') = ?`),y.push(O(h.platformSource))),h.dateRange){let{start:I,end:F}=h.dateRange;I!=null&&I!==""&&(T.push("s.created_at_epoch >= ?"),y.push(ee(I,"start"))),F!=null&&F!==""&&(T.push("s.created_at_epoch <= ?"),y.push(ee(F,"end")))}T.push(r.jsonArrayLikeClause(["s.files_read","s.files_edited"],d.length)),y.push(...d,...d);let N=`
      SELECT s.*, s.discovery_tokens
      FROM session_summaries s
      WHERE ${T.join(" AND ")}
      ORDER BY s.created_at_epoch ${i==="date_asc"?"ASC":"DESC"}
      ${l}
    `;a||y.push(s,o);let R=this.db.prepare(N),A=a?wn(R,y,I=>this.hasDirectChildFileSession(I,e),{limit:s,offset:o}):R.all(...y);return{observations:M,sessions:A}}findByType(e,t={}){let n=[],{limit:s=50,offset:o=0,orderBy:i="date_desc",...a}=t,c={...a,type:e},l=this.buildFilterClause(c,n,"o"),d=this.buildOrderClause(i,!1),u=`
      SELECT o.*, o.discovery_tokens
      FROM observations o
      WHERE ${l}
      ${d}
      LIMIT ? OFFSET ?
    `;return n.push(s,o),this.db.prepare(u).all(...n)}searchUserPrompts(e,t={}){let n=[],{limit:s=20,offset:o=0,orderBy:i="relevance",...a}=t,c=[],l=Q(a);if(l.length>0){let T=Z("s",l,{includeMerged:!1});c.push(T.sql),n.push(...T.params)}if(a.platformSource&&(c.push(`COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`),n.push(O(a.platformSource))),a.dateRange){let{start:T,end:g}=a.dateRange;T!=null&&T!==""&&(c.push("up.created_at_epoch >= ?"),n.push(ee(T,"start"))),g!=null&&g!==""&&(c.push("up.created_at_epoch <= ?"),n.push(ee(g,"end")))}if(!e){if(c.length===0)return[];let T=`WHERE ${c.join(" AND ")}`,N=`
        SELECT
          up.*,
          s.project,
          s.memory_session_id,
          COALESCE(NULLIF(s.platform_source, ''), '${b}') as platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${T}
        ${i==="date_asc"?"ORDER BY up.created_at_epoch ASC, up.id ASC":"ORDER BY up.created_at_epoch DESC, up.id DESC"}
        LIMIT ? OFFSET ?
      `;return n.push(s,o),this.db.prepare(N).all(...n)}let d=/\s/.test(e.trim())?[...new Set(e.split(/[^\p{L}\p{N}]+/u).filter(T=>T.length>=3))].slice(0,50):[],u=d.length>1?d:[e],p=T=>`%${T.replace(/[\\%_]/g,"\\$&")}%`,E=u.map(()=>"up.prompt_text LIKE ? ESCAPE '\\'").join(" OR ");c.push(`(${E})`),n.push(...u.map(p));let m=`WHERE ${c.join(" AND ")}`,S=i==="date_asc"?"up.created_at_epoch ASC, up.id ASC":"up.created_at_epoch DESC, up.id DESC",M="";u.length>1&&i==="relevance"&&(M=u.map(()=>"(up.prompt_text LIKE ? ESCAPE '\\')").join(" + ")+" DESC, ");let y=`ORDER BY ${M}${S}`,h=`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${b}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      ${m}
      ${y}
      LIMIT ? OFFSET ?
    `;return M&&n.push(...u.map(p)),n.push(s,o),this.db.prepare(h).all(...n)}close(){this.db.close()}}});var oc={};zo(oc,{SessionStore:()=>Vn,rollupObservationFileLists:()=>Go});module.exports=Qo(oc);function Go(r){let e=[],t=[],n=new Set,s=new Set;for(let o of r){for(let i of o.files_read??[])!i||n.has(i)||(n.add(i),e.push(i));for(let i of o.files_modified??[])!i||s.has(i)||(s.add(i),t.push(i))}return{files_read:e,files_edited:t}}function qn(r,e,t,n){r?.start!==void 0&&(t.push(`${e} >= ?`),n.push(ee(r.start,"start"))),r?.end!==void 0&&(t.push(`${e} <= ?`),n.push(ee(r.end,"end")))}function Yn(r){let e=Number(r);return Number.isSafeInteger(e)&&e>0?e:void 0}function Kn(r){return typeof r.merged_into_project=="string"&&r.merged_into_project?[r.project,r.merged_into_project]:[r.project]}var Bt,at,jt,v,tc,nc,rc,sc,Vn,ic=f(()=>{Te();Bt=require("bun:sqlite"),at=require("crypto"),jt=Wt(require("path"),1);Os();$();L();Ut();Rn();vs();Sn();ks();Js();to();Mt();_o();Ee();Mo();de();Fn();ko();Xo();Xn();Je();Ft();Wo();Ce();v=r=>typeof r=="object"&&r!==null?JSON.stringify(r):r??null;tc=200,nc=1e3,rc=56,sc=57;Vn=class{db;syncOpsEnabled;statementCache=new Map;constructor(e=ft,t={}){if(this.syncOpsEnabled=t.syncOpsEnabled??!0,e instanceof Bt.Database?this.db=e:(e!==":memory:"&&gt(k),this.db=new Bt.Database(e)),!t.allowSnapshotRecovery)try{es(this.db)}catch(s){throw e instanceof Bt.Database||this.db.close(),s}ve(this.db,z),Dt(this.db),W(this.db)<z&&this.snapshotBeforeBranchSchema(),ns(this.db,z,At),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureToolUseDisposition(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.migrateBranchSchema(),this.migrateDeletedSessionsSchema(),this.db.transaction(()=>this.ensureCommittedToolUsesTable()).immediate(),this.migrateToolUsePlatformIdentity(),this.ensureObservationFileIndex()}ensureObservationFileIndex(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 72").get()){W(this.db)<72&&this.db.run("PRAGMA user_version = 72");return}this.db.run(`CREATE TABLE IF NOT EXISTS observation_files (
        path TEXT NOT NULL,
        observation_id INTEGER NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
        PRIMARY KEY (path, observation_id)
      )`),this.db.run("CREATE INDEX IF NOT EXISTS idx_observation_files_observation ON observation_files(observation_id)");let e=t=>`SELECT o.id, je.value FROM observations o, json_each(o.${t}) je
         WHERE json_valid(o.${t}) AND json_type(o.${t}) = 'array' AND je.type = 'text'`;this.db.run(`INSERT OR IGNORE INTO observation_files(observation_id, path)
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,new Date().toISOString()),W(this.db)<72&&this.db.run("PRAGMA user_version = 72")}).immediate()}indexObservationFiles(e,t,n){let s=new Set;for(let i of[...t,...n])typeof i=="string"&&i.length>0&&s.add(i);if(s.size===0)return;let o=this.cachedStatement("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let t of["native_prompt_id","native_prompt_hash"])e.some(n=>n.name===t)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${t} TEXT`);this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`)}).immediate()}refreshUnicodeTitleNormKeys(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 65").get())return;let e=this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),t=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let n of we(e)){let s=n;t.run(rt(s.project,s.platform_source,s.title,ke(s.agent_id,s.agent_type)),s.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),t.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(t=>t.name)}hasUniqueIndexOnColumns(e,t){return this.db.query(`PRAGMA index_list(${e})`).all().some(s=>{if(s.unique!==1)return!1;let o=this.getIndexColumns(s.name);return o.length===t.length&&o.every((i,a)=>i===t[a])})}resolvePromptSessionDbId(e,t,n){if(t!==void 0)return t;let s=n?O(n):void 0;return s?this.db.prepare(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(rc,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),n=this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="worker_pid");if(!(e&&!n)){if(n)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),_.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(s){_.warn("DB","Failed to drop worker_pid column from pending_messages",{},s instanceof Error?s:new Error(String(s)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),t=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),n=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!t&&n&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${b}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${b}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),t){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let a=i instanceof Error?i:new Error(String(i));throw _.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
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
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,a),this.db.run("COMMIT")}catch(c){this.db.run("ROLLBACK");let l=c instanceof Error?c:new Error(String(c));throw _.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},l),c}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,t){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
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
    `),this.db.run("DROP TABLE user_prompts"),this.db.run("ALTER TABLE user_prompts_new RENAME TO user_prompts"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString())}ensurePendingMessagesSessionToolUniqueIndex(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(35);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString());return}let n=this.hasUniqueIndexOnColumns("pending_messages",["session_db_id","tool_use_id"]);if(!(e&&n)){this.db.run("BEGIN TRANSACTION");try{this.recreatePendingSessionToolUniqueIndex(e),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw _.error("DB","Failed to recreate ux_pending_session_tool index, rolled back",{},o),s}}}recreatePendingSessionToolUniqueIndex(e){this.db.run("DROP INDEX IF EXISTS ux_pending_session_tool"),this.db.run(`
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
    `),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString())}ensureSyncedAtColumns(){for(let e of["observations","session_summaries","user_prompts"])this.db.query(`PRAGMA table_info(${e})`).all().some(s=>s.name==="synced_at")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN synced_at INTEGER`),_.debug("DB",`Added synced_at column to ${e} table`)),this.db.run(`CREATE INDEX IF NOT EXISTS idx_${e}_unsynced ON ${e}(id) WHERE synced_at IS NULL`);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(39,new Date().toISOString())}ensureSyncOriginColumns(){for(let e of["observations","session_summaries","user_prompts"]){let t=this.db.query(`PRAGMA table_info(${e})`).all(),n=new Set(t.map(s=>s.name));n.has("origin_device_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_device_id TEXT`),_.debug("DB",`Added origin_device_id column to ${e} table`)),n.has("origin_local_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_local_id TEXT`),_.debug("DB",`Added origin_local_id column to ${e} table`)),n.has("sync_rev")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`),_.debug("DB",`Added sync_rev column to ${e} table`)),this.db.run(`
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
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(t=>t.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],t=(i,a)=>this.db.query(`PRAGMA table_info(${i})`).all().find(c=>c.name===a),n=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>n(t(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let a=this.db.query(`PRAGMA table_info(${i.table})`).all(),c=a.find(d=>d.name===i.column);if(!c)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let d of we(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let u=d;if(u.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is REAL and unrecoverably rounded`);if(u.storage_type!=="integer"&&u.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} has unsupported ${u.storage_type} storage`);try{fe(u.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is not a positive canonical uint64 revision`)}}if(n(c))continue;if(a.some(d=>d.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let l=this.db.prepare(`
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
    `);let n=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!n){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:d,kind:u}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${d}
            WHERE origin_device_id IS NULL
          `).run(u),this.db.prepare(`
            UPDATE ${d} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let l=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,l),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,l)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&t)return;let o=Date.parse(n.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${n.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:c}of e)this.db.prepare(`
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
      `);for(let o of s){if(o.origin_device_id!==null)continue;let i=Qe(o.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(i,o.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),_.debug("DB",`Normalized prefixed concept tags in ${t} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),t=this.db.query("PRAGMA table_info(pending_messages)").all(),n=new Set(t.map(i=>i.name)),o=["retry_count","failed_at_epoch","completed_at_epoch"].filter(i=>n.has(i));if(!(e&&o.length===0)){if(o.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let i of o)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${i}`),_.debug("DB",`Dropped dead column ${i} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK"),_.warn("DB","Failed to drop dead columns from pending_messages",{},i instanceof Error?i:new Error(String(i)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString())}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),_.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),_.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),_.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),_.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let t=this.db.prepare(`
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
    `),_.warn("DB",`Created ${t} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(n=>n.table==="sdk_sessions"&&n.from==="memory_session_id"&&n.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,t,n){let s=this.db.query(`PRAGMA table_info(${e})`).all(),o=s.filter(i=>!n.includes(i.name));for(let i of o){let a=i.type?` ${i.type}`:"",c=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${t} ADD COLUMN "${i.name}"${a}${c}`),_.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return s.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}_.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let n=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!n.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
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
    `);for(let a of o){let c=a.type?` ${a.type}`:"",l=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${c}${l}`),_.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...n,...o.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
      INSERT INTO session_summaries_new (${i})
      SELECT ${i}
      FROM session_summaries
    `),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("session_summaries"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString()),_.debug("DB","Successfully removed UNIQUE constraint from session_summaries.memory_session_id")}addObservationHierarchicalFields(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(8))return;if(this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="title")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString());return}_.debug("DB","Adding hierarchical fields to observations table"),this.db.run(`
      ALTER TABLE observations ADD COLUMN title TEXT;
      ALTER TABLE observations ADD COLUMN subtitle TEXT;
      ALTER TABLE observations ADD COLUMN facts TEXT;
      ALTER TABLE observations ADD COLUMN narrative TEXT;
      ALTER TABLE observations ADD COLUMN concepts TEXT;
      ALTER TABLE observations ADD COLUMN files_read TEXT;
      ALTER TABLE observations ADD COLUMN files_modified TEXT;
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString()),_.debug("DB","Successfully added hierarchical fields to observations table")}makeObservationsTextNullable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(9))return;let n=this.db.query("PRAGMA table_info(observations)").all().find(s=>s.name==="text");if(!n||n.notnull===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString());return}_.debug("DB","Making observations.text nullable"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("observations"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.db.run(`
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
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),_.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let t=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(t).length>0&&(this.db.run(`INSERT INTO ${t}(${t}) VALUES('rebuild')`),this.db.run(e==="observations"?ot:it))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}_.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),_.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;_.debug("DB","Checking session ID columns for semantic clarity rename");let t=0,n=(s,o,i)=>{let a=this.db.query(`PRAGMA table_info(${s})`).all(),c=a.some(d=>d.name===o);return a.some(d=>d.name===i)?!1:c?(this.db.run(`ALTER TABLE ${s} RENAME COLUMN ${o} TO ${i}`),_.debug("DB",`Renamed ${s}.${o} to ${i}`),!0):(_.warn("DB",`Column ${o} not found in ${s}, skipping rename`),!1)};n("sdk_sessions","claude_session_id","content_session_id")&&t++,n("sdk_sessions","sdk_session_id","memory_session_id")&&t++,n("pending_messages","claude_session_id","content_session_id")&&t++,n("observations","sdk_session_id","memory_session_id")&&t++,n("session_summaries","sdk_session_id","memory_session_id")&&t++,n("user_prompts","claude_session_id","content_session_id")&&t++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),t>0?_.debug("DB",`Successfully renamed ${t} session ID columns`):_.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),_.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),t=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!t){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}_.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let n=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],s=`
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
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(s,n,o)),t&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,i,c)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),_.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(l){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),l instanceof Error?l:new Error(String(l))}}recreateObservationsWithCascade(e,t,n){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(n),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,t,n){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(n),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),_.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),n=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(s=>s.name==="custom_title");e&&n||(n||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),_.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let t=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),s=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&t&&s||(t||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${b}'`),_.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${b}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),s||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),t=e.some(s=>s.name==="generated_by_model"),n=e.some(s=>s.name==="relevance_count");t&&n||(t||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),n||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),t=e.some(s=>s.name==="observed_model"),n=e.some(s=>s.name==="observed_billing");t&&n||(t||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),n||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}migrateToolUsePlatformIdentity(){this.db.transaction(()=>{vn(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,new Date().toISOString()),W(this.db)<71&&this.db.run("PRAGMA user_version = 71")}).immediate()}ensureToolUsesTable(){vn(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString())}ensureToolUseDisposition(){Fs(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString())}ensureWorkStateTable(){Qs(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString())}migrateBranchSchema(){this.db.transaction(()=>{lo(this.db),uo(this.db);let e=this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)");try{let t=new Date().toISOString();e.run(67,t),e.run(68,t)}finally{e.finalize()}W(this.db)<68&&this.db.run("PRAGMA user_version = 68")}).immediate()}migrateDeletedSessionsSchema(){this.db.transaction(()=>{is(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,new Date().toISOString()),W(this.db)<69&&this.db.run("PRAGMA user_version = 69")}).immediate()}snapshotBeforeBranchSchema(){try{if(!this.db.query("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get())return;let n=this.db.query("PRAGMA database_list").all().find(s=>s.name==="main")?.file;if(!n||jt.default.basename(n)!==Oe)return;new kt({dataDir:jt.default.dirname(jt.default.resolve(n)),enabled:!0}).takeSnapshot()}catch(e){_.warn("DB","Could not snapshot memory before the branch schema migration; continuing",{},e instanceof Error?e:new Error(String(e)))}}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,new Date().toISOString()),W(this.db)<70&&this.db.run("PRAGMA user_version = 70")}hasCommittedToolUse(e,t,n){return!t||!n?!1:this.db.prepare(`SELECT 1 FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?`).get(O(e),t,n)!=null}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let t=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),n=O(e.platformSource),s=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&t.run(n,e.contentSessionId,o,s)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,t){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,t)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(t=>t.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(t=>t.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(sc,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(n=>n.name),t=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||t.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(ot)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(it)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(n){throw this.db.run("ROLLBACK"),_.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},n instanceof Error?n:new Error(String(n))),n}_.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:t.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(n=>n.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let t="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let n=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(t);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(t),n.changes>0&&_.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:n.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(t=>t.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),_.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(t=>t.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),_.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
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
    `),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_advisor_calls_tool_use ON advisor_calls(tool_use_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_session ON advisor_calls(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project ON advisor_calls(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project_nocase ON advisor_calls(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_occurred ON advisor_calls(occurred_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(58,new Date().toISOString())}recordAdvisorCall(e){let t=new Date,n=this.db.prepare(`
      INSERT OR IGNORE INTO advisor_calls
      (session_db_id, content_session_id, project, platform_source, tool_use_id, advisor_model, cwd, last_user_message, transcript_path, transcript_byte_offset, advice, occurred_at_epoch, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,t.toISOString(),t.getTime());return n.changes>0?{id:Number(n.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,t,n,s){let o="SELECT * FROM advisor_calls",i=[],a=[];n?(a.push("project COLLATE NOCASE = ?"),i.push(n)):(a.push("project != ?"),i.push(Xe)),s&&(a.push("platform_source = ?"),i.push(s)),o+=` WHERE ${a.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(t+1,e);let c=this.db.prepare(o).all(...i);return{items:c.slice(0,t),hasMore:c.length>t,offset:e,limit:t}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),t=this.db.query("PRAGMA table_info(observations)").all(),n=t.some(i=>i.name==="agent_type"),s=t.some(i=>i.name==="agent_id");n||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),s||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(c=>c.name==="agent_type"),a=o.some(c=>c.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw _.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),s}}dedupePendingMessagesByToolUseId(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let t=this.db.query("PRAGMA table_info(observations)").all(),n=t.some(o=>o.name==="memory_session_id"),s=t.some(o=>o.name==="content_hash");if(!n||!s){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let i=o instanceof Error?o:new Error(String(o));throw _.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},i),o}}dedupeObservationsByContentHash(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString())}addObservationsMetadataColumn(){this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="metadata")||(this.db.run("ALTER TABLE observations ADD COLUMN metadata TEXT"),_.debug("DB","Added metadata column to observations table (#2116)")),this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_observations_source_fingerprint ON observations(
        project,
        CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END,
        id DESC
      ) WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END IS NOT NULL
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(30,new Date().toISOString())}updateMemorySessionId(e,t){let n=this.db.prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE id = ?
    `).get(e);!n||n.memory_session_id===t||this.db.transaction(()=>{this.db.prepare(`
        UPDATE sdk_sessions
        SET memory_session_id = ?
        WHERE id = ?
      `).run(t,e),this.db.prepare(`
        UPDATE tool_uses
        SET memory_session_id = ?
        WHERE session_db_id = ?
      `).run(t,e),t&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,t){if(!this.syncOpsEnabled)return;let n=JSON.parse(JSON.stringify(t));if(n.op==="set_prompt_session"){let s=n.target;s?.origin_device_id===null&&(s.origin_device_id="self")}Ct(n),t.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(t.target?.origin_device_id??null,String(t.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,at.randomUUID)(),String(e),JSON.stringify(t),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let t=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!t?.memory_session_id)return;this.db.transaction(()=>{let s=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(s.length===0)return;let o=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let i of s){let a=Qe(i.sync_rev);o.run(a,i.id),this.enqueueMutationOp(a,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:i.id},fields:{memory_session_id:t.memory_session_id,project:t.project,content_session_id:t.content_session_id,platform_source:t.platform_source}})}})()}markSessionCompleted(e){let t=Date.now(),n=new Date(t).toISOString();this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'completed', completed_at = ?, completed_at_epoch = ?
      WHERE id = ?
    `).run(n,t,e)}reopenCompletedSession(e){this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'active', completed_at = NULL, completed_at_epoch = NULL
      WHERE id = ? AND status = 'completed'
    `).run(e)}ensureMemorySessionIdRegistered(e,t,n){let s=this.db.prepare(`
      SELECT id, memory_session_id, worker_port FROM sdk_sessions WHERE id = ?
    `).get(e);if(!s)throw new Error(`Session ${e} not found in sdk_sessions`);return s.memory_session_id===null?(this.db.transaction(()=>{this.db.prepare(`
          UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?
        `).run(t,e),this.requeuePromptSync(e)})(),_.info("DB","Registered memory_session_id before storage (FK fix)",{sessionDbId:e,newId:t})):s.memory_session_id!==t&&_.debug("DB","Keeping the registered memory_session_id",{sessionDbId:e,registered:s.memory_session_id,offered:t}),typeof n=="number"&&s.worker_port!==n&&this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(n,e),s.memory_session_id??t}getProjectReadKeys(e){return bn(this.db,e)}getAllProjects(e){let t=e?O(e):void 0,n=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
    `,s=[Xe];return t&&(n+=" AND COALESCE(platform_source, ?) = ?",s.push(b,t)),n+=" ORDER BY project ASC",this.db.prepare(n).all(...s).map(i=>i.project)}getProjectCatalog(){let e=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${b}') as platform_source,
        project,
        MAX(started_at_epoch) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
      GROUP BY COALESCE(platform_source, '${b}'), project
      ORDER BY latest_epoch DESC
    `).all(Xe),t=[],n=new Set,s=new Map;for(let i of e){let a=O(i.platform_source),c=s.get(a);c||s.set(a,c=new Set),c.add(i.project),n.has(i.project)||(n.add(i.project),t.push(i.project))}let o=rs([...s.keys()]);return{projects:t,sources:o,projectsBySource:Object.fromEntries(o.map(i=>[i,[...s.get(i)??[]]]))}}getSessionCatalog(e={}){let t=Math.min(Math.max(Math.trunc(e.limit??tc),1),nc),n=Math.max(Math.trunc(e.offset??0),0),s=`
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
    `,o=[Xe];e.project&&(s+=" AND s.project COLLATE NOCASE = ?",o.push(e.project)),e.platformSource&&(s+=` AND COALESCE(s.platform_source, '${b}') = ?`,o.push(O(e.platformSource))),s+=" ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ? OFFSET ?",o.push(t+1,n);let i=this.db.prepare(s).all(...o);return{sessions:i.slice(0,t),hasMore:i.length>t}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${b}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,t,n,s){return wo(this.db,e,st(t),n,this.resolvePromptSessionDbId(e,s)??void 0)}getRecentSessionsWithStatus(e,t=3,n){let s=this.getProjectReadKeys([e]),o=Z("s",s.length?s:[e],{includeMerged:!1}),i=[...o.params],a="";return n&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`,i.push(O(n))),i.push(t),this.db.prepare(`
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
    `).all(...i)}getObservationsForSession(e,t){let n=[e],s="";return t&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?
        )
      `,n.push(O(t))),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${s}
      ORDER BY created_at_epoch ASC
    `).all(...n)}getObservationById(e,t){return t?this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?
    `).get(e,O(t))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return Bs(this.db,e)}linkToolUsesToObservation(e){return js(this.db,e)}setToolUseDisposition(e){return Xs(this.db,e)}findSessionsWithPendingToolUses(e){return Hs(this.db,e)}getPendingToolUses(e,t){return $s(this.db,e,t)}getToolUsesByIds(e,t={}){return Gs(this.db,e,t)}queryToolUseIndex(e={}){return Ys(this.db,e)}queryToolUses(e={}){return qs(this.db,e)}appendWorkStateEntry(e){let t=Zs(this.db,e);return Y({projects:[e.project]},"appendWorkStateEntry"),t}getWorkStateEntries(e,t){return zs(eo(this.db,this.getProjectReadKeys(e),t),e)}countToolUses(e={}){return Vs(this.db,e)}getObservationsByIds(e,t={}){if(e.length===0)return[];let{orderBy:n="date_desc",platformSource:s,type:o,concepts:i,files:a}=t,c=Yn(t.limit),l=Q(t),d=n==="relevance",u=n==="date_asc"?"ASC":"DESC",p=d?"":`ORDER BY o.created_at_epoch ${u}, o.id ${u}`,E=c&&!d?"LIMIT ?":"",m=[JSON.stringify(e)],S=[];if(qn(t.dateRange,"o.created_at_epoch",S,m),l.length>0){let N=Z("o",l,{includeMerged:!0});S.push(N.sql),m.push(...N.params)}if(s&&(S.push(`COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`),m.push(O(s))),o)if(Array.isArray(o)){let N=o.map(()=>"?").join(",");S.push(`o.type IN (${N})`),m.push(...o)}else S.push("o.type = ?"),m.push(o);if(i){let N=Array.isArray(i)?i:[i],R=`CASE WHEN json_valid(o.concepts) THEN CASE
        WHEN json_type(o.concepts) = 'array' THEN o.concepts
        WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
        ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`,A=N.map(()=>`EXISTS (SELECT 1 FROM json_each(${R}) WHERE type = 'text' AND value = ?)`);A.length>0&&(m.push(...N),S.push(`(${A.join(" OR ")})`))}if(a){let N=Array.isArray(a)?a:[a],R=I=>`CASE WHEN json_valid(${I}) THEN CASE WHEN json_type(${I}) = 'array' THEN ${I} ELSE '[]' END ELSE '[]' END`,A=N.map(()=>`(EXISTS (SELECT 1 FROM json_each(${R("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${R("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);A.length>0&&(N.forEach(I=>{let F=I.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");m.push(`%${F}%`,`%${F}%`)}),S.push(`(${A.join(" OR ")})`))}let M=S.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${S.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";E&&m.push(c);let h=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${M}
      ${p}
      ${E}
    `).all(...m);if(!d)return h;let T=new Map(h.map(N=>[N.id,N])),g=e.map(N=>T.get(N)).filter(N=>!!N);return c?g.slice(0,c):g}getSummaryForSession(e,t){let n=[e],s="";return t&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${b}') = ?
        )
      `,n.push(O(t))),this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${s}
      ORDER BY created_at_epoch DESC, id DESC
      LIMIT 1
    `).get(...n)||null}getSessionById(e){return this.db.prepare(`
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
    `).get(b,O(t),e)?.id??null}setSessionObservedMetadata(e,t,n){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(t||null,n||null,e)}getSdkSessionsBySessionIds(e,t=[]){if(e.length===0&&t.length===0)return[];let n=[...new Set(e),...new Set(t)],s=new Map;for(let o=0;o<n.length;o+=500){let i=n.slice(o,o+500),a=i.filter(u=>typeof u=="string"),c=i.filter(u=>typeof u=="number"),l=[];a.length&&l.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),c.length&&l.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${c.map(()=>"?").join(",")}))`);let d=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${b}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${l.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let u of d.all(...i))s.set(u.id,u)}return[...s.values()].sort((o,i)=>i.started_at_epoch-o.started_at_epoch)}getPromptNumberFromUserPrompts(e,t,n){let s=this.resolvePromptSessionDbId(e,t),o=s!==null?"session_db_id = ?":"content_session_id = ?",i=s!==null?s:e;return n!==void 0?this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${o} AND created_at_epoch <= ?
      `).get(i,n).count:this.db.prepare(`
      SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${o}
    `).get(i).count}getLatestPromptTextFromUserPrompts(e,t){let n=this.resolvePromptSessionDbId(e,t),s=n!==null?"session_db_id = ?":"content_session_id = ?",o=n!==null?n:e;return this.db.prepare(`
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
    `).get(e,t)?.prompt_text??null}isSessionDeleted(e,t,n){return Lt(this.db,e,t,n)}restoreDeletedSession(e,t){return this.db.prepare("DELETE FROM deleted_sessions WHERE content_session_id = ? AND platform_source = ?").run(e,O(t)).changes>0}createSDKSession(e,t,n,s,o){let i=new Date,a=i.getTime(),c=o?O(o):b;if(this.isSessionDeleted(e,c))return 0;let l=st(n);return s&&this.validateSetTitleMutation(e,c,s),this.db.transaction(()=>{let d=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(b,c,e);if(d){if(t&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(t,d.id),l&&l!==$n&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(l,d.id,$n),s){let p=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(d.id);p&&p.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(s,d.id),this.enqueueSetTitleOp(e,c,s))}return d.id}let u=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,t,c,l,s||null,i.toISOString(),a);return s&&this.enqueueSetTitleOp(e,c,s),Number(u.lastInsertRowid)}).immediate()}setSessionCwd(e,t,n){t.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(t,n??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}enqueueSetTitleOp(e,t,n){let s=this.validateSetTitleMutation(e,t,n);this.enqueueMutationOp("1",s)}validateSetTitleMutation(e,t,n){let s={op:"set_title",target:{content_session_id:e,platform_source:t},fields:{custom_title:n}};return Ct(s),s}saveUserPrompt(e,t,n,s,o,i){let a=new Date,c=a.getTime(),l=st(n),d=this.resolvePromptSessionDbId(e,s);return this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(d,e,t,l,a.toISOString(),c,o??null,i??null).lastInsertRowid}saveNativeUserPrompt(e,t,n,s,o=s){if(!n||n.length>256||/[\s\x00-\x1f\x7f]/.test(n))throw new Error("Invalid native prompt identity");let i=st(s),a=(0,at.createHash)("sha256").update($t(o).trim()).digest("hex");return this.db.transaction(()=>{let c=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(t,n);if(c){if(c.native_prompt_hash!==a)throw new Error("Native prompt identity was reused with different text");return{id:c.id,promptNumber:c.prompt_number,duplicate:!0}}let l=this.getPromptNumberFromUserPrompts(e,t)+1;return this.reopenCompletedSession(t),{id:this.saveUserPrompt(e,l,i,t,n,a),promptNumber:l,duplicate:!1}}).immediate()}getUserPrompt(e,t,n){let s=this.resolvePromptSessionDbId(e,n);return s!==null?this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(s,t)?.prompt_text??null:this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,t)?.prompt_text??null}dedupConfig(){let e=B.loadFromFile(le),t=(s,o)=>{let i=Number(e[s]);return Number.isFinite(i)?i:o},n=(s,o)=>Math.trunc(t(s,o));return{enabled:e.MEMINDEX_DEDUP_ENABLED==="true",cosineThreshold:t("MEMINDEX_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:n("MEMINDEX_DEDUP_IDF_VETO_DF",10),minSharedTokens:n("MEMINDEX_DEDUP_MIN_SHARED_TOKENS",2),maxScan:n("MEMINDEX_DEDUP_MAX_SCAN",2e3),maxBackfillRows:n("MEMINDEX_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:n("MEMINDEX_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,t=100,n){let s="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=n??null;return e?this.db.prepare(`${s}WHERE c.project = ? AND ${o}${i}`).all(e,a,a,t):this.db.prepare(`${s}WHERE ${o}${i}`).all(a,a,t)}resolveDedupCandidate(e,t){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(t,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return Co(this.db,this.dedupConfig())}maintainDedupOnInsert(e,t,n,s){Io(this.db,e,n),vo(this.db,e,s.minProjectDocs)&&Lo(this.db,e,t,n,s)}storeObservation(e,t,n,s,o=0,i,a,c={}){if(!On(n.title))throw new Error("storeObservation requires a non-empty title");let l=this.storeObservations(e,t,[n],null,s,o,i,a,c);return{id:l.observationIds[0],createdAtEpoch:l.createdAtEpoch,mergedIntoExisting:l.mergedIntoExisting[0]??!1}}storeSummary(e,t,n,s,o=0,i){let a=i??Date.now(),c=new Date(a).toISOString(),d=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,t,n.request,n.investigated,n.learned,n.completed,n.next_steps,JSON.stringify(n.files_read??[]),JSON.stringify(n.files_edited??[]),n.notes,s||null,o,c,a);return Y({projects:[t]},"storeSummary"),{id:Number(d.lastInsertRowid),createdAtEpoch:a}}storeObservations(e,t,n,s,o,i=0,a,c,l={}){let d=a??Date.now(),u=new Date(d).toISOString(),p=ws(d),E=new Date(d),m=this.dedupConfig(),S=O(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),y=this.db.transaction(()=>{let h=[],T=[],g=[],N=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced, branch)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),R=this.cachedStatement("SELECT id, type, subtitle, facts, concepts FROM observations WHERE memory_session_id = ? AND content_hash = ?");for(let I of n){if(!On(I.title)){_.debug("DB","Skipping observation with empty title");continue}let F=Ds(e,I.title,I.narrative),_e=xt(F,I),te=F,Ue=R.get(e,_e);if(Ue){tt(this.db,Ue.id,E),h.push(Ue.id),T.push(!1);continue}let Jn=rt(t,S,I.title,ke(I.agent_id,I.agent_type));if(m.enabled){let Se=R.get(e,te);if(Se&&xt(F,Se)!==_e&&(te=_e,Se=null),Se){tt(this.db,Se.id,E),h.push(Se.id),T.push(!1);continue}let ct=l.skipTitleDedup?null:Ro(this.db,t,Jn,I.title);if(ct){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(ct.id),tt(this.db,ct.id,E),h.push(ct.id),T.push(!0);continue}}let zn=()=>N.all(e,t,I.type,I.title,I.subtitle,JSON.stringify(I.facts),I.narrative,JSON.stringify(I.concepts),JSON.stringify(I.files_read),JSON.stringify(I.files_modified),o||null,i,I.agent_type??null,I.agent_id??null,te,u,d,c||null,I.metadata??null,Jn,p.dates,p.lastReinforced,l.branch??null)[0],ce=zn(),he=ce?null:R.get(e,te);if(he&&te===F&&xt(F,he)!==_e&&(te=_e,ce=zn(),he=ce?null:R.get(e,te)),ce){m.enabled&&this.maintainDedupOnInsert(t,ce.id,I.title,m),this.indexObservationFiles(ce.id,I.files_read,I.files_modified),h.push(ce.id),T.push(!1),g.push(ce.id);continue}if(!he)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${te}`);tt(this.db,he.id,E),h.push(he.id),T.push(!1)}let A=null;if(s){let I=Go(n),F=s.files_read??I.files_read,_e=s.files_edited??I.files_edited,Ue=this.cachedStatement(`
          INSERT INTO session_summaries
          (memory_session_id, project, request, investigated, learned, completed,
           next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(e,t,s.request,s.investigated,s.learned,s.completed,s.next_steps,JSON.stringify(F),JSON.stringify(_e),s.notes,o||null,i,u,d);A=Number(Ue.lastInsertRowid)}return l.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(l.committedToolUses),{observationIds:h,mergedIntoExisting:T,insertedObservationIds:g,summaryId:A,createdAtEpoch:d}}).immediate();return Y({projects:[t]},"storeObservations"),y}updateDiscoveryTokens(e,t,n){if(e.length===0&&t===null)return;let s=new Set;this.db.transaction(()=>{let o=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`);for(let i of e){let a=o.all(n,n,i,n);for(let c of a)for(let l of Kn(c))s.add(l)}t!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = ?,
          synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END WHERE id = ?`).run(n,n,t)})(),s.size>0&&Y({projects:[...s]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,t={}){if(e.length===0)return[];let{orderBy:n="date_desc",platformSource:s}=t,o=Yn(t.limit),i=Q(t),a=n==="relevance",c=n==="date_asc"?"ASC":"DESC",l=a?"":`ORDER BY ss.created_at_epoch ${c}, ss.id ${c}`,d=o&&!a?"LIMIT ?":"",u=[JSON.stringify(e)],p=[];if(qn(t.dateRange,"ss.created_at_epoch",p,u),i.length>0){let h=Z("ss",i,{includeMerged:!0});p.push(h.sql),u.push(...h.params)}s&&(p.push(`COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`),u.push(O(s)));let E=p.length>0?`AND ${p.join(" AND ")}`:"";d&&u.push(o);let S=this.db.prepare(`
      SELECT ss.*
      FROM session_summaries ss
      LEFT JOIN sdk_sessions s ON s.memory_session_id = ss.memory_session_id
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${E}
      ${l}
      ${d}
    `).all(...u);if(!a)return S;let M=new Map(S.map(h=>[h.id,h])),y=e.map(h=>M.get(h)).filter(h=>!!h);return o?y.slice(0,o):y}getUserPromptsByIds(e,t={}){if(e.length===0)return[];let{orderBy:n="date_desc",platformSource:s}=t,o=Yn(t.limit),i=Q(t),a=n==="relevance",c=n==="date_asc"?"ASC":"DESC",l=a?"":`ORDER BY up.created_at_epoch ${c}, up.id ${c}`,d=o&&!a?"LIMIT ?":"",u=[JSON.stringify(e)],p=[];if(qn(t.dateRange,"up.created_at_epoch",p,u),i.length>0){let h=Z("s",i,{includeMerged:!1});p.push(h.sql),u.push(...h.params)}s&&(p.push(`COALESCE(NULLIF(s.platform_source, ''), '${b}') = ?`),u.push(O(s)));let E=p.length>0?`AND ${p.join(" AND ")}`:"";d&&u.push(o);let S=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${b}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${E}
      ${l}
      ${d}
    `).all(...u);if(!a)return S;let M=new Map(S.map(h=>[h.id,h])),y=e.map(h=>M.get(h)).filter(h=>!!h);return o?y.slice(0,o):y}getTimelineAroundTimestamp(e,t=10,n=10,s,o,i){return this.getTimelineAroundObservation(null,e,t,n,s,o,i)}getTimelineAroundObservation(e,t,n=10,s=10,o,i,a){let c=Q({project:o,projects:a}),l=i?O(i):void 0,d=(g,N,R=!1)=>{let A=[],I=[];if(c.length>0){let F=Z(g,c,{includeMerged:R});A.push(F.sql),I.push(...F.params)}return l&&(A.push(`COALESCE(NULLIF(${N}.platform_source, ''), '${b}') = ?`),I.push(l)),{clause:A.length>0?`AND ${A.join(" AND ")}`:"",params:I}},u=d("o","src",!0),p=d("ss","src",!0),E=d("s","s"),m,S;if(e!==null){let g=`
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
      `;try{let R=this.db.prepare(g).all(t,e,...u.params,n+1),A=this.db.prepare(N).all(t,e,...u.params,s+1);if(R.length===0&&A.length===0)return{observations:[],sessions:[],prompts:[]};m=R.length>0?R[R.length-1].created_at_epoch:t,S=A.length>0?A[A.length-1].created_at_epoch:t}catch(R){return R instanceof Error?_.error("DB","Error getting boundary observations",{project:o},R):_.error("DB","Error getting boundary observations with non-Error",{},new Error(String(R))),{observations:[],sessions:[],prompts:[]}}}else{let g=`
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
      `;try{let R=this.db.prepare(g).all(t,...u.params,n),A=this.db.prepare(N).all(t,...u.params,s);m=R.length>0?R[R.length-1].created_at_epoch:t,S=A.length>0?A[A.length-1].created_at_epoch:t}catch(R){return R instanceof Error?_.error("DB","Error getting boundary timestamps",{project:o},R):_.error("DB","Error getting boundary timestamps with non-Error",{},new Error(String(R))),{observations:[],sessions:[],prompts:[]}}}for(let g of[{alias:"ss",from:"session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id",scope:p},{alias:"up",from:"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id",scope:E}])for(let N of[{comparison:"<",order:"DESC",depth:n},{comparison:">",order:"ASC",depth:s}]){if(N.depth===0)continue;let A=this.db.prepare(`
          SELECT ${g.alias}.created_at_epoch
          FROM ${g.from}
          WHERE ${g.alias}.created_at_epoch ${N.comparison} ? ${g.scope.clause}
          ORDER BY ${g.alias}.created_at_epoch ${N.order}
          LIMIT ?
        `).all(t,...g.scope.params,N.depth).at(-1)?.created_at_epoch??t;m=Math.min(m,A),S=Math.max(S,A)}let M=(g,N,R,A)=>this.db.prepare(`
      SELECT * FROM (
        SELECT ${g} FROM ${N}
        WHERE ${R}.created_at_epoch >= ? AND ${R}.created_at_epoch < ? ${A.clause}
        ORDER BY ${R}.created_at_epoch DESC, ${R}.id DESC LIMIT ?
      )
      UNION ALL
      SELECT ${g} FROM ${N}
      WHERE ${R}.created_at_epoch = ? ${A.clause}
      UNION ALL
      SELECT * FROM (
        SELECT ${g} FROM ${N}
        WHERE ${R}.created_at_epoch > ? AND ${R}.created_at_epoch <= ? ${A.clause}
        ORDER BY ${R}.created_at_epoch ASC, ${R}.id ASC LIMIT ?
      )
      ORDER BY created_at_epoch ASC, id ASC
    `).all(m,t,...A.params,n,t,...A.params,t,S,...A.params,s),y=M("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",u),h=M("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",p),T=M(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${b}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",E);return{observations:y,sessions:h.map(g=>({id:g.id,memory_session_id:g.memory_session_id,project:g.project,request:g.request,completed:g.completed,next_steps:g.next_steps,created_at:g.created_at,created_at_epoch:g.created_at_epoch})),prompts:T.map(g=>({id:g.id,content_session_id:g.content_session_id,prompt_number:g.prompt_number,prompt_text:g.prompt_text,project:g.project,platform_source:g.platform_source,created_at:g.created_at,created_at_epoch:g.created_at_epoch}))}}getOrCreateManualSession(e,t=b){let n=O(t),s=`manual-${e}-${n}`,o=`manual-content-${e}-${n}`,i=this.db.prepare(`SELECT memory_session_id FROM sdk_sessions
      WHERE content_session_id = ? AND project = ? AND platform_source = ?`).get(o,e,n);if(i)return i.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(s);if(a?.project===e&&O(a.platform_source)===n)return a.memory_session_id;let c=a?`${s}-${(0,at.randomUUID)()}`:s,l=new Date;return this.db.prepare(`
      INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
      VALUES (?, ?, ?, ?, ?, ?, 'active')
    `).run(c,o,e,n,l.toISOString(),l.getTime()),_.info("SESSION","Created manual session",{memorySessionId:c,project:e,platformSource:n}),c}close(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear();try{this.db.close(!0)}catch(e){_.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let t=this.statementCache.get(e);return t||(t=this.db.prepare(e),this.statementCache.set(e,t)),t}importSdkSession(e){let t=O(e.platform_source);if(this.isSessionDeleted(e.content_session_id,t,e.memory_session_id))return{imported:!1,id:0};let n=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(t,e.content_session_id);if(n)return{imported:!1,id:n.id};let s=e.custom_title??null;if(s!==null&&typeof s!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,t,e.user_prompt,s,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return _.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};if(this.isSessionDeleted(null,void 0,e.memory_session_id))return{imported:!1,id:0};let t=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,v(e.request),v(e.investigated),v(e.learned),v(e.completed),v(e.next_steps),v(e.files_read),v(e.files_edited),v(e.notes),e.prompt_number??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};let s=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,v(e.request),v(e.investigated),v(e.learned),v(e.completed),v(e.next_steps),v(e.files_read),v(e.files_edited),v(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null);return Y({projects:Kn(e)},"importSessionSummary"),{imported:!0,id:s.lastInsertRowid}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return _.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};if(this.isSessionDeleted(null,void 0,e.memory_session_id))return{imported:!1,id:0};let t=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,v(e.text),e.type,v(e.title),v(e.subtitle),v(e.facts),v(e.narrative),v(e.concepts),v(e.files_read),v(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};for(let i of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[i]!=null&&typeof e[i]!="string")throw new TypeError(`Imported ${i} must be a string or null`);let n=e.occurrence_count??1;if(!Number.isSafeInteger(n)||n<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let s=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let a=s.run(e.memory_session_id,e.project,v(e.text),e.type,v(e.title),v(e.subtitle),v(e.facts),v(e.narrative),v(e.concepts),v(e.files_read),v(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,e.merged_into_project??null,e.metadata??null,e.generated_by_model??null,n,e.reinforcement_dates??null,e.last_reinforced??null).lastInsertRowid;hn(this.db,a,e.files_read,e.files_modified);let c=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(a);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(rt(e.project,c.platform_source,c.title,ke(c.agent_id,c.agent_type)),a);let l=this.dedupConfig();return l.enabled&&this.maintainDedupOnInsert(e.project,a,c.title,l),a})();return Y({projects:Kn(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let t=null,n=e.platform_source?O(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let p=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${b}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);p&&p.content_session_id===e.content_session_id&&(!n||O(p.platform_source)===n)&&(t=p.id)}t===null&&(t=this.resolvePromptSessionDbId(e.content_session_id,void 0,n));let s=t===null?n:this.db.prepare("SELECT platform_source FROM sdk_sessions WHERE id = ?").get(t).platform_source;if(this.isSessionDeleted(e.content_session_id,s??null))return{imported:!1,id:0};let o=t!==null?"session_db_id = ?":"content_session_id = ?",i=t??e.content_session_id,a=e.native_prompt_id??null,l=(a===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE ${o} AND native_prompt_id = ?
    `).get(i,a))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE ${o} AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${a===null?"":"AND native_prompt_id IS NULL"}
    `).get(i,e.prompt_number,v(e.prompt_text),e.created_at_epoch);return l?{imported:!1,id:l.id}:{imported:!0,id:this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(t,e.content_session_id,e.prompt_number,v(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null).lastInsertRowid}}}});ic();0&&(module.exports={SessionStore,rollupObservationFileLists});
//# sourceMappingURL=SessionStore.js.map
