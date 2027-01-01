'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {PROVIDERS,readTeamConfig,parseReply,modelPrompt,accountEnv,accountCheck,cliChat,createProviderTeam}=require('./team-providers');
const {runTeam}=require('./team-agent');
const fakeKey='sk-or-v1-TEST-KEY-NOT-REAL-0000000000';
const defs=[{type:'function',function:{name:'execute_luau',parameters:{type:'object',properties:{}}}}];
const reply=(name='execute_luau')=>JSON.stringify({content:'',calls:[{name,arguments:{code:'return 1'}}]});
test('team config requires explicit cloud consent, ignores unknown providers and never requires a missing key for other workers',()=>{
 assert.throws(()=>readTeamConfig({providers:['codex']},{}),/Hyväksy/);
 assert.throws(()=>readTeamConfig({providers:['arbitrary']},{}),/Valitse/);
 assert.deepEqual(readTeamConfig({providers:['codex','openrouter','unknown','codex'],teamCloudConsent:true},{}),{providers:['codex','openrouter'],openrouterKey:''});
 assert.deepEqual(readTeamConfig({providers:['deepseek','qwen']},{}),{providers:['deepseek','qwen'],openrouterKey:''});
});
test('action protocol validates tool names, argument objects and refuses raw images',()=>{
 assert.equal(parseReply(reply(),defs).tool_calls[0].function.arguments.code,'return 1');
 assert.throws(()=>parseReply(reply('publish'),defs),/tuntematonta/);
 assert.throws(()=>parseReply('not json',defs),/JSON/);
 assert.throws(()=>parseReply('{"content":"","calls":[]}',defs),/tyhjän/);
 assert.throws(()=>modelPrompt([{role:'user',images:['raw']}],defs),/paikallisena/);
});
test('CLI processes use fixed arguments, isolated CWD, no supplied keys, no direct Studio MCP',async()=>{
 for(const name of ['codex','claude','gemini']){
  let cwd; const r=await cliChat(name,[{role:'user',content:'Build game'}],defs,new AbortController().signal,async(n,args,options)=>{
   assert.equal(n,name);cwd=options.cwd;assert.ok(fs.existsSync(cwd));assert.ok(options.input.includes('Build game'));assert.ok(!args.includes('Build game'));
   assert.ok(!options.env.OPENAI_API_KEY&&!options.env.ANTHROPIC_API_KEY&&!options.env.GEMINI_API_KEY);
   if(name==='codex')assert.ok(args.includes('--ignore-user-config')&&args.includes('read-only'));
   if(name==='claude')assert.ok(args.includes('--strict-mcp-config')&&args.includes('--tools='));
   if(name==='gemini'){const settings=JSON.parse(fs.readFileSync(path.join(cwd,'.gemini/settings.json'),'utf8'));assert.deepEqual(settings.tools.core,['workbench_no_local_tools']);assert.equal(settings.security.auth.enforcedType,'oauth-personal');assert.ok(args.includes('none')&&args.includes('plan'));}
   return {code:0,stdout:name==='gemini'?JSON.stringify({response:reply()}):reply(),stderr:''};
  });
  assert.equal(r.tool_calls[0].function.name,'execute_luau');assert.equal(fs.existsSync(cwd),false);
 }
});
test('CLI authentication checks reject API-key logins; environment does not leak arbitrary secrets',async()=>{
 assert.deepEqual(accountEnv('codex',{PATH:'x',OPENAI_API_KEY:'secret',TEST_SECRET:'secret',HOME:'h'}),{PATH:'x',HOME:'h'});
 const ok=await accountCheck('codex',null,async()=>({code:0,stdout:'Logged in using ChatGPT',stderr:''}));assert.equal(ok,true);
 assert.equal(await accountCheck('codex',null,async()=>({code:0,stdout:'Logged in using an API key',stderr:''})),false);
 assert.equal(await accountCheck('claude',null,async()=>({code:0,stdout:JSON.stringify({loggedIn:true,authMethod:'api_key'})})),false);
 assert.equal(await accountCheck('claude',null,async()=>({code:0,stdout:JSON.stringify({loggedIn:true,authMethod:'claude.ai',subscriptionType:'pro'})})),true);
});
function mock({failClaude=false}={}){
 const decisions=[],writes=[],used=[],toolCalls=[];
 const tools=['get_studio_state','search_game_tree','execute_luau'].map(name=>({name,inputSchema:{type:'object',properties:{}}}));
 let owner='';
 function respond(provider,messages,defs){
  used.push(provider); if(!defs.length)return {content:'Plan'};
  if(messages.some(m=>m.role==='tool'))return {content:'Done'};
  const role=messages[1].content.match(/Your role: (\w+)/)?.[1];
  owner=provider;decisions.push([role,provider]);
  const write=['world','gameplay','ui','vfx','integration'].includes(role);
  return {content:'',tool_calls:[{id:'one',function:{name:write?'execute_luau':'search_game_tree',arguments:{}}}]};
 }
 const deps={
  status:async()=>({available:true,model:'qwen3.5:9b',models:['qwen3.5:9b','deepseek-r1:8b']}),
  accountCheck:async()=>true,
  openMcp:()=>({initialize:async()=>tools,call:async(name)=>{toolCalls.push(name);if(name==='execute_luau')writes.push(owner);return {content:[{type:'text',text:name==='get_studio_state'?'Edit mode':'OK'}]};},close(){}}),
  ollamaChat:async(messages,defs,model)=>{
   if(model==='deepseek-r1:8b'){
    const p=JSON.parse(messages[0].content.split('\n\n').pop());
    const a=respond('deepseek',p.messages,p.tools);
    return {content:JSON.stringify({content:a.content,calls:(a.tool_calls||[]).map(t=>({name:t.function.name,arguments:t.function.arguments}))})};
   }
   return respond('qwen',messages,defs);
  },
  cliChat:async(name,messages,defs)=>{
   assert.ok(messages.every(m=>!m.images?.length));
   if(name==='claude'&&failClaude){used.push(name);throw Error('quota');}
   return {...respond(name,messages,defs),actualModel:name};
  },
  freeChat:async(messages,defs,key)=>{assert.equal(key,fakeKey);return {...respond('openrouter',messages,defs),actualModel:'test/free'};}
 };
 return {deps,decisions,writes,used,toolCalls};
}
test('all six selected providers actually participate; five actual worker roles issue real MCP calls',async()=>{
 const f=mock(),job={controller:new AbortController()};
 await runTeam(job,{folder:'.',goal:'Original game',providerConfig:{providers:PROVIDERS,openrouterKey:fakeKey}},f.deps);
 assert.deepEqual(f.writes,['gemini','claude','qwen','deepseek','codex']);
 for(const p of PROVIDERS){assert.ok(f.used.includes(p),p);assert.ok(job.modelUsage.providers[p]>0,p);assert.equal(job.providers[p].status,'active');}
 assert.ok(!JSON.stringify(job).includes(fakeKey));
});
test('unavailable CLI falls back to Qwen without repeating existing mutations, other selected providers continue',async()=>{
 const f=mock({failClaude:true}),job={controller:new AbortController()};
 await runTeam(job,{folder:'.',goal:'Original game',providerConfig:{providers:PROVIDERS,openrouterKey:fakeKey}},f.deps);
 assert.deepEqual(f.writes,['gemini','qwen','qwen','deepseek','codex']);
 assert.equal(job.providers.claude.status,'unavailable');assert.equal(job.modelUsage.providers.claude,0);assert.ok(job.modelUsage.providers.openrouter>0);
});
test('no cloud model gets raw references or screen captures and missing DeepSeek/key do not call providers',async()=>{
 let called=0;const statuses={};const controller=new AbortController();
 const t=createProviderTeam({providers:['codex','deepseek','openrouter'],openrouterKey:''},{model:'qwen',models:[]},{accountCheck:async()=>{called++;return true;}},controller.signal,(p,s)=>statuses[p]=s);
 assert.equal(await t.choose('references',[{role:'user',images:['raw']}],[]),null);
 assert.equal(await t.choose('director',[{role:'tool',images:['screen']}],defs),null);
 assert.equal(await t.choose('vfx',[{role:'user',content:'x'}],defs),null);
 assert.equal(await t.choose('qa',[{role:'user',content:'x'}],defs),null);
 assert.equal(called,0);assert.equal(statuses.deepseek,'unavailable');assert.equal(statuses.openrouter,'unavailable');
});
