'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {freeChat,apiMessages,ollamaMessages,FreeModelError}=require('./free-models');
const {runTeam}=require('./team-agent');
const fakeKey='sk-or-v1-TEST-KEY-NOT-REAL-0000000000';
const defs=[{type:'function',function:{name:'execute_luau',parameters:{type:'object',properties:{code:{type:'string'}}}}}];
const answer=(message,model='test/free')=>({ok:true,json:async()=>({model,usage:{cost:0},choices:[{message}]})});
test('requests use fixed free-only model, zero price, no paid fallback list or plugins',async()=>{
 const r=await freeChat([{role:'user',content:'build'}],defs,fakeKey,new AbortController().signal,async(url,request)=>{
   assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');assert.equal(request.redirect,'error');
   const body=JSON.parse(request.body);assert.equal(body.model,'openrouter/free');assert.deepEqual(body.provider.max_price,{prompt:0,completion:0,request:0});
   assert.equal(body.models,undefined);assert.equal(body.plugins,undefined);assert.equal(body.tools[0].function.name,'execute_luau');
   assert.equal(request.headers.Authorization,'Bearer '+fakeKey);
   return answer({content:'',tool_calls:[{id:'one',function:{name:'execute_luau',arguments:'{"code":"return 1"}'}}]});
 });
 assert.deepEqual(r.tool_calls[0].function.arguments,{code:'return 1'});assert.equal(r.actualModel,'test/free');
});
test('tool result ID survives cloud roundtrip and Ollama receives native object arguments',()=>{
 const history=[{role:'assistant',content:'',tool_calls:[{id:'one',function:{name:'execute_luau',arguments:{code:'return 1'}}}]},{role:'tool',tool_name:'execute_luau',tool_call_id:'one',content:'OK'}];
 const cloud=apiMessages(history);assert.equal(cloud[0].tool_calls[0].function.arguments,'{"code":"return 1"}');assert.equal(cloud[1].tool_call_id,'one');
 const local=ollamaMessages(history);assert.deepEqual(local[0].tool_calls,[{function:{name:'execute_luau',arguments:{code:'return 1'}}}]);assert.equal(local[1].tool_call_id,undefined);
});
test('raw media is never sent to cloud',async()=>{
 let called=false;await assert.rejects(freeChat([{role:'user',content:'x',images:['raw-base64']}],[],fakeKey,new AbortController().signal,async()=>{called=true;}),/vain Ollamassa/);assert.equal(called,false);
});
test('free quota exhaustion and invalid tool calls fail safely, no retry through paid endpoints',async()=>{
 let n=0;await assert.rejects(freeChat([{role:'user',content:'x'}],[],fakeKey,null,async()=>{n++;return {ok:false,status:429};}),/käyttöraja/);assert.equal(n,1);
 await assert.rejects(freeChat([{role:'user',content:'x'}],defs,fakeKey,null,async()=>answer({tool_calls:[{function:{name:'publish',arguments:'{}'}}]})),/tuntematonta työkalua/);
});
test('reported nonzero cost stops cloud response before any tool is called',async()=>{
 await assert.rejects(freeChat([{role:'user',content:'x'}],defs,fakeKey,null,async()=>({ok:true,json:async()=>({usage:{cost:0.01},choices:[{message:{content:'ok'}}]})})),/poikkeavan kustannuksen/);
});
function mockDeps({quota=false}={}){
 let cloud=0,local=0,writes=0,reviewed=0;
 const tools=['get_studio_state','search_game_tree','execute_luau'].map(name=>({name,inputSchema:{type:'object',properties:{}}}));
 function model(messages,defs,external){
   if(!defs.length)return {content:'Plan'};
   if(messages.some(m=>m.role==='tool'))return {content:'Done'};
   const build=/Your role: (world|gameplay|ui|vfx)\b/.test(messages[1].content);
   return {content:'',tool_calls:[{...(external?{id:'call1'}:{}),function:{name:build?'execute_luau':'search_game_tree',arguments:{}}}]};
 }
 return {get stats(){return {cloud,local,writes,reviewed};},deps:{
 status:async()=>({available:true,model:'fake-ollama'}),
 openMcp:()=>({initialize:async()=>tools,call:async(name)=>{if(name==='execute_luau')writes++;return {content:[{type:'text',text:name==='get_studio_state'?'Edit mode':'OK'}]};},close(){}}),
 ollamaChat:async(messages,defs)=>{local++;return model(messages,defs,false);},
 freeChat:async(messages,defs,key)=>{cloud++;assert.equal(key,fakeKey);assert.ok(messages.every(m=>!m.images?.length));if(quota&&cloud===3)throw new FreeModelError('Ilmainen kiintiö loppui.',429);return {...model(messages,defs,true),actualModel:'test-free'};},
 reviewPlan:async()=>{reviewed++;return 'review';}
 }};
}
test('cloud agents actually make Studio write decisions while media stays local',async()=>{
 const f=mockDeps(),job={controller:new AbortController()};const dir=fs.mkdtempSync(path.join(os.tmpdir(),'free-model-test-'));const image=path.join(dir,'sample.jpg');fs.writeFileSync(image,'mock');
 try{await runTeam(job,{folder:dir,references:[{type:'image',path:image,name:'sample.jpg'}],freeCloudKey:fakeKey,reviewers:['codex','claude']},f.deps);
 assert.equal(f.stats.writes,4);assert.ok(f.stats.cloud>=10);assert.ok(f.stats.local>=1);assert.equal(f.stats.reviewed,0);assert.ok(!job.output.includes(fakeKey));assert.ok(!JSON.stringify(job).includes(fakeKey));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('quota stops cloud for this job and Ollama completes remaining build without repeating mutations',async()=>{
 const f=mockDeps({quota:true}),job={controller:new AbortController()};
 await runTeam(job,{folder:'.',goal:'Original game',freeCloudKey:fakeKey},f.deps);
 assert.equal(f.stats.cloud,3);assert.equal(f.stats.writes,4);assert.ok(f.stats.local>0);assert.match(job.output,/Jatketaan paikallisella Ollamalla/);
});
