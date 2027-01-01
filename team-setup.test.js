'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {prepareProviders,openRouterStatus,openLogin,installSpec,installCli}=require('./team-setup');
const {readTeamConfig,PROVIDERS,createProviderTeam}=require('./team-providers');
const {runTeam}=require('./team-agent');
const KEY='sk-or-v1-TEST-KEY-NOT-REAL-0000000000';
const ok={code:0,stdout:'ready',stderr:''};
test('explicit consent required before auto-install; partial setup is separately opted into',()=>{
 assert.throws(()=>readTeamConfig({providers:['deepseek'],autoPrepare:true},{}),/Hyväksy/);
 const config=readTeamConfig({providers:['deepseek'],autoPrepare:true,setupConsent:true},{});assert.equal(config.autoPrepare,true);assert.equal(config.allowPartialSetup,false);
 assert.equal(readTeamConfig({providers:['deepseek'],autoPrepare:true,setupConsent:true,allowPartialSetup:true},{}).allowPartialSetup,true);
 assert.ok(installSpec('claude','win32').args.includes('@anthropic-ai/claude-code@latest'));
 assert.throws(()=>installSpec('arbitrary','win32'),/Tuntematon/);
 assert.throws(()=>installSpec('codex','linux'),/Windows/);
});
function mocks({installedInitially=false,failClaude=false,missingKey=false}={}){
 let models=['qwen3.5:9b'];if(installedInitially)models.push('deepseek-r1:8b');
 const installed=new Set(installedInitially?['codex','claude','gemini']:['codex']),authed=new Set(installedInitially?['codex','claude','gemini']:['codex']);
 const commands=[],events=[],statusCalls=[];
 const deps={
  status:async()=>({available:true,model:'qwen3.5:9b',models:[...models]}),
  ollamaChat:async(m,t,model)=>{events.push('probe:'+model);assert.ok(m.every(x=>!x.images?.length));return {content:'READY'};},
  setupRunner:async(name,args,opt)=>{
   commands.push([name,...args]);assert.equal(opt.env?.OPENROUTER_API_KEY,undefined);assert.equal(opt.env?.ANTHROPIC_API_KEY,undefined);
   if(args[0]==='--version')return installed.has(name)?ok:{code:1,stdout:'',stderr:''};
   if(name==='npm'){
    const pkg=args.at(-1),p={'@openai/codex':'codex','@google/gemini-cli':'gemini','@anthropic-ai/claude-code@latest':'claude'}[pkg];
    assert.ok(p);assert.ok(args.includes('--registry=https://registry.npmjs.org'));installed.add(p);events.push('install:'+p);return ok;
   }
   if(name==='ollama'){
    assert.deepEqual(args,['pull','deepseek-r1:8b']);opt.onProgress('pulling 20%');models.push('deepseek-r1:8b');events.push('pull:deepseek');return ok;
   }
   throw new Error('Unexpected '+name);
  },
  accountCheck:async p=>authed.has(p)&&!(p==='claude'&&failClaude),
  openLogin:async p=>{events.push('login:'+p);authed.add(p);return true;},
  setupProbe:async (p,history,tools)=>{assert.ok(authed.has(p));assert.ok(history.every(x=>!x.images?.length));assert.equal(tools.length,0);events.push('probe:'+p);return {content:'READY'};},
  openRouterStatus:async key=>{assert.equal(key,KEY);events.push('key-status');return {remaining:50};},
  freeChat:async (history,tools,key)=>{assert.equal(key,KEY);assert.equal(tools.length,0);events.push('probe:openrouter');return {content:'READY'};}
 };
 return {deps,commands,events,statusCalls,key:missingKey?'':KEY,mark:(p,s,d)=>statusCalls.push([p,s,d])};
}
test('missing Claude, Gemini and DeepSeek are installed automatically; logins + actual safe probes verify every chosen provider',async()=>{
 const f=mocks();
 const results=await prepareProviders({providers:PROVIDERS,openrouterKey:f.key},{signal:new AbortController().signal,onStatus:f.mark,deps:f.deps,platform:'win32'});
 assert.deepEqual(Object.keys(results).sort(),[...PROVIDERS].sort());
 for(const p of PROVIDERS)assert.equal(results[p].status,'ready',p);
 assert.ok(f.events.includes('install:claude')&&f.events.includes('install:gemini')&&f.events.includes('pull:deepseek'));
 assert.ok(f.events.includes('login:claude')&&f.events.includes('login:gemini'));assert.ok(!f.events.includes('login:codex'));
 assert.ok(f.events.indexOf('login:claude')<f.events.indexOf('probe:claude'));
 assert.ok(f.events.includes('probe:deepseek-r1:8b')&&f.events.includes('probe:qwen3.5:9b')&&f.events.includes('probe:openrouter'));
 assert.ok(f.statusCalls.some(([p,s])=>p==='deepseek'&&s==='installing'));
 assert.ok(!JSON.stringify(results).includes(KEY));
});
test('already working tools and accounts are not installed or logged in again',async()=>{
 const f=mocks({installedInitially:true});
 const results=await prepareProviders({providers:PROVIDERS,openrouterKey:f.key},{signal:new AbortController().signal,deps:f.deps,platform:'win32'});
 assert.ok(PROVIDERS.every(p=>results[p].status==='ready'));
 assert.ok(f.commands.every(c=>c[1]==='--version'));
 assert.ok(!f.events.some(x=>x.startsWith('login:')||x.startsWith('install:')||x==='pull:deepseek'));
});
test('only selected services are installed, missing OpenRouter key and Claude account are reported honestly',async()=>{
 const f=mocks({failClaude:true,missingKey:true});
 const results=await prepareProviders({providers:['claude','openrouter'],openrouterKey:f.key},{signal:new AbortController().signal,deps:f.deps,platform:'win32'});
 assert.equal(results.qwen.status,'ready');assert.equal(results.claude.status,'unavailable');assert.equal(results.openrouter.status,'unavailable');assert.ok(!results.gemini&&!results.deepseek&&!results.codex);
 assert.ok(!f.events.includes('probe:claude')&&!f.events.includes('key-status')&&!f.events.includes('install:gemini'));
});
test('OpenRouter preflight uses only fixed GET key endpoint and returns a sanitized quota; no paid invocation',async()=>{
 const result=await openRouterStatus(KEY,null,async(url,r)=>{
  assert.equal(url,'https://openrouter.ai/api/v1/key');assert.equal(r.redirect,'error');assert.equal(r.headers.Authorization,'Bearer '+KEY);
  return {ok:true,json:async()=>({data:{label:'private-label',free_model_daily_requests:{remaining:42}}})};
 });assert.deepEqual(result,{remaining:42});
 await assert.rejects(openRouterStatus(KEY,null,async()=>({ok:false,status:401})),/ei kelvannut/);
});
test('interactive Windows login starts an encoded fixed PowerShell window; credentials are not piped or logged',async()=>{
 let folder;
 const result=await openLogin('gemini',null,async(name,args,opt)=>{
  assert.equal(name,'powershell');assert.ok(args.includes('-EncodedCommand'));folder=opt.cwd;assert.ok(fs.existsSync(folder));
  const script=Buffer.from(args.at(-1),'base64').toString('utf16le');
  assert.match(script,/Start-Process/);assert.match(script,/-WindowStyle Normal/);assert.match(script,/-Wait/);
  const settings=JSON.parse(fs.readFileSync(folder+'/.gemini/settings.json','utf8'));assert.equal(settings.security.auth.enforcedType,'oauth-personal');assert.equal(opt.input,undefined);
  return ok;
 },'win32');assert.equal(result,true);assert.equal(fs.existsSync(folder),false);
});
test('failed official npm Claude installation tries official WinGet fallback only, then verifies installed executable',async()=>{
 let found=false;const commands=[];
 await installCli('claude',null,async(name,args)=>{commands.push([name,...args]);if(name==='npm')return {code:1};if(name==='winget'){found=true;return ok;}if(name==='claude')return found?ok:{code:1};throw Error('no');},'win32');
 assert.ok(commands.some(c=>c[0]==='winget'&&c.includes('Anthropic.ClaudeCode')&&c.includes('--scope')));
});
test('strict preparation failure stops BEFORE any Studio read or write, so failed workers are not silently replaced',async()=>{
 let mcp=0;const job={controller:new AbortController()};
 const config={providers:['claude','qwen'],autoPrepare:true,allowPartialSetup:false};
 await assert.rejects(runTeam(job,{folder:'.',goal:'Original game',providerConfig:config},{
   prepareProviders:async(c,{onStatus})=>{onStatus('qwen','ready','Ready');onStatus('claude','unavailable','No compatible login');return {qwen:{status:'ready'},claude:{status:'unavailable',detail:'No compatible login'}};},
   openMcp:()=>{mcp++;throw Error('should not open');}
 }),/Peliä ei aloitettu/);
 assert.equal(mcp,0);assert.equal(job.setupPhase,'blocked');assert.ok(job.team.every(x=>x.state==='skipped'));
});
test('preflight result prevents unavailable providers from being retried mid-job',async()=>{
 let checks=0;const t=createProviderTeam({providers:['claude','codex','qwen'],preflight:{claude:{status:'unavailable',detail:'Login missing'},codex:{status:'ready'}}},{model:'qwen',models:[]},{accountCheck:async()=>{checks++;return true;},cliChat:async()=>({content:'ready'})},new AbortController().signal,()=>{});
 assert.equal(await t.choose('gameplay',[{role:'user',content:'x'}],[]),null);
 assert.ok(await t.choose('director',[{role:'user',content:'x'}],[]));assert.equal(checks,0);
});
test('OpenRouter rejected image modality automatically retries same analysis with text once, not paid routes',async()=>{
 let vision=0,text=0;const controller=new AbortController();
 const t=createProviderTeam({providers:['openrouter'],openrouterKey:KEY,shareReferenceFrames:true},{model:'qwen',models:[]},{
   freeVisionChat:async()=>{vision++;const e=new Error('unsupported modality');e.code=404;throw e;},
   freeChat:async()=>{text++;return {content:'text reply'};}
 },controller.signal,()=>{});
 const sample='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=';
 const result=await t.consult('openrouter','references',[{role:'user',content:'review'}],[sample]);
 assert.equal(result.evidenceMode,'text');assert.equal(vision,1);assert.equal(text,1);
});
