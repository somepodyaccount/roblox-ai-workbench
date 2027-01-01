'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {prepareDesktop,fingerprint}=require('./desktop-setup');
const {spawn}=require('node:child_process');
const path=require('node:path');
test('startup checks local applications, prepares selected providers before build',async()=>{
 const order=[],job={controller:new AbortController(),output:''};
 const config={providers:['qwen','codex','claude'],allowPartialSetup:false};
 const result=await prepareDesktop(job,config,{openStudio:async()=>order.push('studio'),ensureOllama:async()=>order.push('ollama'),prepareProviders:async(c,{onStatus})=>{order.push('providers');onStatus('qwen','ready','OK');return {qwen:{status:'ready'},codex:{status:'ready'},claude:{status:'unavailable'}};}});
 assert.deepEqual(order,['studio','ollama','providers']);assert.equal(job.setupPhase,'blocked');assert.equal(result.claude.status,'unavailable');
});
test('partial preparation requires an explicit option and Qwen is required',async()=>{
 for(const [allow,qwen,phase] of [[true,'ready','complete'],[false,'ready','blocked'],[true,'unavailable','blocked']]){
  const job={controller:new AbortController(),output:''};
  await prepareDesktop(job,{providers:['qwen','claude'],allowPartialSetup:allow},{openStudio:async()=>{},ensureOllama:async()=>{},prepareProviders:async()=>({qwen:{status:qwen},claude:{status:'unavailable'}})});
  assert.equal(job.setupPhase,phase);
 }
});
test('cache fingerprint changes with selected providers and key, does not expose credentials',()=>{
 const c={providers:['qwen','openrouter'],openrouterKey:'fake-test-key'};
 assert.notEqual(fingerprint(c),fingerprint({...c,openrouterKey:'other'}));assert.notEqual(fingerprint(c),fingerprint({...c,providers:['qwen']}));assert.ok(!fingerprint(c).includes(c.openrouterKey));
});
test('native process binds random loopback port, requires secret and does not serve a web UI',async()=>{
 const token='test-local-only-token';
 const child=spawn(process.execPath,[path.join(__dirname,'server.js')],{cwd:__dirname,env:{...process.env,PORT:'0',WORKBENCH_NATIVE_TOKEN:token},stdio:['ignore','pipe','pipe']});
 try{
  const port=await new Promise((resolve,reject)=>{
   let out='',err='';const timer=setTimeout(()=>reject(new Error('startup timeout '+err)),10000);
   child.stdout.on('data',d=>{out+=d;const m=out.match(/NATIVE_READY (\d+)/);if(m){clearTimeout(timer);resolve(+m[1]);}});
   child.stderr.on('data',d=>err+=d);
   child.once('error',e=>{clearTimeout(timer);reject(e);});child.once('exit',c=>{clearTimeout(timer);reject(new Error('exit '+c+' '+err));});
  });
  const base='http://127.0.0.1:'+port,headers={'x-workbench-native':token,'content-type':'application/json'};
  assert.equal((await fetch(base+'/api/version')).status,403);
  const v=await fetch(base+'/api/version',{headers});assert.equal(v.status,200);assert.equal((await v.json()).app,'codex-claude-workbench');
  assert.equal((await fetch(base+'/',{headers})).status,404);
  assert.equal((await fetch(base+'/api/native/prepare',{method:'POST',headers,body:JSON.stringify({providers:['qwen'],autoPrepare:true})})).status,400);
  const refused=await fetch(base+'/api/native/prepare',{method:'POST',headers,body:JSON.stringify({providers:['claude','qwen'],autoPrepare:true,setupConsent:true,teamCloudConsent:true})});assert.equal(refused.status,400);assert.match((await refused.json()).error,/Claude Code/);
  const body={stage:'roblox-team',folder:__dirname,goal:'Original game',aiMode:'team',providers:['qwen'],autoPrepare:true,setupConsent:true};
  assert.equal((await fetch(base+'/api/jobs',{method:'POST',headers,body:JSON.stringify(body)})).status,409);
  const blocked=await fetch(base+'/api/jobs',{method:'POST',headers,body:JSON.stringify({...body,providers:['claude','qwen'],teamCloudConsent:true})});assert.equal(blocked.status,400);assert.match((await blocked.json()).error,/Claude Code/);
 }finally{child.kill();await new Promise(r=>child.once('close',r));}
});
test('native gameplay uses selected Codex, never Claude Code',async()=>{
 const {createProviderTeam}=require('./team-providers');const called=[];
 const team=createProviderTeam({providers:['codex','qwen'],nativeNoClaude:true,preflight:{codex:{status:'ready'}}},{model:'qwen',models:[]},{cliChat:async name=>{called.push(name);return {content:'implementation'};}},new AbortController().signal,()=>{});
 const answer=await team.choose('gameplay',[{role:'user',content:'original mechanic'}],[]);
 assert.equal(answer.provider,'codex');assert.deepEqual(called,['codex']);
});
