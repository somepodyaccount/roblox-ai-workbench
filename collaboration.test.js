'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {runTeam}=require('./team-agent');
const {PROVIDERS,createProviderTeam,readTeamConfig,cliVisionChat,REVIEW_CAPS}=require('./team-providers');
const {freeVisionChat}=require('./free-models');
const {referenceImages}=require('./reference-media');
const SAMPLE='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=';
const KEY='sk-or-v1-TEST-KEY-NOT-REAL-0000000000';
test('reference frames require a separate explicit opt-in and selected visual provider',()=>{
 assert.equal(readTeamConfig({providers:['codex'],teamCloudConsent:true},{}).shareReferenceFrames,undefined);
 assert.equal(readTeamConfig({providers:['codex'],teamCloudConsent:true,shareReferenceFrames:true},{}).shareReferenceFrames,true);
 assert.throws(()=>readTeamConfig({providers:['codex'],shareReferenceFrames:true},{}),/Hyväksy/);
 assert.throws(()=>readTeamConfig({providers:['qwen'],teamCloudConsent:true,shareReferenceFrames:true},{}),/Kuv|Ruudun/);
 assert.equal(referenceImages([SAMPLE,SAMPLE,SAMPLE,'https://example.com/image.jpg']).length,2);
 assert.deepEqual(referenceImages(['raw','file:///secret']),[]);
});
test('OpenRouter vision keeps free router and zero-price guard, accepts only sample image bytes and no mutation tools',async()=>{
 const answer=await freeVisionChat([{role:'system',content:'Read only'},{role:'user',content:'Compare sample',images:[SAMPLE]}],KEY,null,async(url,r)=>{
  assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
  const body=JSON.parse(r.body);assert.equal(body.model,'openrouter/free');assert.deepEqual(body.provider.max_price,{prompt:0,completion:0,request:0});assert.equal(body.tools,undefined);
  assert.equal(body.messages[1].content[1].image_url.url,'data:image/png;base64,'+SAMPLE);
  return {ok:true,json:async()=>({model:'vision/free',usage:{cost:0},choices:[{message:{content:'Visible sample'}}]})};
 });assert.equal(answer.content,'Visible sample');
});
test('Codex sample review uses controlled temporary image attachments, not paths from model output',async()=>{
 let folder;
 const result=await cliVisionChat('codex',[{role:'user',content:'Inspect sample'}],[SAMPLE,SAMPLE,SAMPLE],null,async(name,args,opt)=>{
  folder=opt.cwd;const index=args.map((a,i)=>a==='--image'?i:-1).filter(i=>i>=0);
  assert.equal(index.length,2);
  for(const i of index){assert.equal(path.dirname(args[i+1]),folder);assert.deepEqual(fs.readFileSync(args[i+1]),Buffer.from(SAMPLE,'base64'));}
  assert.ok(!opt.input.includes(SAMPLE));assert.ok(args.includes('read-only'));assert.ok(args.includes('--ignore-user-config'));
  return {code:0,stdout:'{"content":"Sample report","calls":[]}',stderr:''};
 });
 assert.equal(result.content,'Sample report');assert.equal(fs.existsSync(folder),false);
});
function mock(){
 const events=[],toolCalls=[],used=[],workReports=[];
 let activeExternal=0,maxExternal=0,localBusy=0,owner='';
 const tools=['get_studio_state','search_game_tree','execute_luau'].map(name=>({name,inputSchema:{type:'object',properties:{}}}));
 let sampleNum=0;
 function respond(p,messages,defs){
  used.push(p);
  assert.ok(messages.every(m=>!m.images?.length));
  const content=messages.map(x=>x.content).join('\n');
  if(content.includes('joint read-only discussion')){
   const stage=content.match(/Stage: ([^.]+)/)?.[1];
   events.push({type:'review',p,stage,content});
   return {content:'Peer-'+p+'-'+stage+' recommends inspect motion and connect trigger'};
  }
  if(!defs.length){workReports.push({p,content});return {content:'Draft analysis or plan'};}
  if(messages.some(m=>m.role==='tool'))return {content:'Verified work report'};
  const role=messages[1].content.match(/Your role: (\w+)/)?.[1];
  workReports.push({p,role,content});owner=p;
  return {content:'',tool_calls:[{id:'one',function:{name:['world','gameplay','ui','vfx','integration'].includes(role)?'execute_luau':'search_game_tree',arguments:{}}}]};
 }
 async function external(p,messages,defs,frames=false){
  activeExternal++;maxExternal=Math.max(maxExternal,activeExternal);
  await new Promise(r=>setTimeout(r,2));activeExternal--;
  if(frames)events.push({type:'image-peer',p,count:frames.length});
  return {...respond(p,messages,defs),actualModel:p};
 }
 const deps={
  status:async()=>({available:true,model:'qwen3.5:9b',models:['qwen3.5:9b','deepseek-r1:8b']}),
  accountCheck:async()=>true,
  extractVideo:async(file,dir)=>{
   const frames=Array.from({length:13},(_,i)=>{const p=path.join(dir,'frame-'+i+'.png');fs.writeFileSync(p,Buffer.from(SAMPLE,'base64'));return {path:p,time:i};});return {frames,duration:13,fps:1};
  },
  openMcp:()=>({initialize:async()=>tools,call:async(name)=>{toolCalls.push({name,owner});return {content:[{type:'text',text:name==='get_studio_state'?'Edit mode':'OK'}]};},close(){}}),
  ollamaChat:async(messages,defs,model)=>{
   localBusy++;assert.equal(localBusy,1,'local GPU models never overlap');
   try{
    if(model==='deepseek-r1:8b'){
      const p=JSON.parse(messages[0].content.split('\n\n').pop());
      const a=respond('deepseek',p.messages,p.tools);
      return {content:JSON.stringify({content:a.content,calls:(a.tool_calls||[]).map(t=>({name:t.function.name,arguments:t.function.arguments}))})};
    }
    if(messages.some(m=>m.images?.length)){
      events.push({type:'local-sample',n:++sampleNum,content:messages[1].content});
      return {content:'Qwen observation '+sampleNum};
    }
    return respond('qwen',messages,defs);
   }finally{localBusy--;}
  },
  cliChat:async(p,messages,defs)=>external(p,messages,defs),
  freeChat:async(messages,defs,key)=>{assert.equal(key,KEY);return external('openrouter',messages,defs);},
  cliVisionChat:async(p,messages,frames)=>{assert.ok(['codex','claude'].includes(p));assert.ok(frames.every(x=>x===SAMPLE));return external(p,messages,[],frames);},
  freeVisionChat:async(messages,key)=>{assert.equal(key,KEY);const frames=messages.at(-1).images;assert.ok(frames.every(x=>x===SAMPLE));return external('openrouter',messages.map(({images,...m})=>m),[],frames);}
 };
 return {deps,events,used,toolCalls,workReports,maxExternal:()=>maxExternal};
}
test('five videos: peers participate before the next batch, late-video checkpoint still collaborative, peers influence plan and actual builders',async()=>{
 const f=mock(),job={controller:new AbortController()};
 const references=Array.from({length:5},(_,i)=>({type:'video',name:'Video '+(i+1),path:'mock'}));
 await runTeam(job,{folder:'.',references,providerConfig:{providers:PROVIDERS,openrouterKey:KEY}},f.deps);
 const sampleEvents=f.events.filter(e=>e.type==='local-sample');assert.equal(sampleEvents.length,20);
 const beforeSecond=f.events.slice(0,f.events.indexOf(sampleEvents[1]));
 for(const p of PROVIDERS.filter(p=>p!=='qwen'))assert.ok(beforeSecond.some(x=>x.type==='review'&&x.p===p),p);
 assert.match(sampleEvents[1].content,/Peer-/);
 assert.ok(job.collaboration.some(e=>e.title.startsWith('Video 5/5')), 'late video checkpoint present');
 assert.ok(job.collaboration.every(e=>e.mode==='text'));assert.ok(!f.events.some(x=>x.type==='image-peer'));
 for(const phase of ['plan','build','qa'])for(const p of PROVIDERS)assert.ok(job.collaboration.some(e=>e.phase===phase&&e.provider===p),phase+' '+p);
 assert.ok(f.workReports.some(r=>r.content.includes('Team planning suggestions: Peer-')||r.content.includes('Team planning suggestions: Codex: Peer-')));
 assert.ok(f.workReports.some(r=>r.role==='gameplay'&&/Peer recommendations for this step:.*Peer-/s.test(r.content)));
 assert.ok(f.workReports.some(r=>r.role==='qa'&&/Peer QA suggestions.*Peer-/s.test(r.content)));
 assert.equal(f.toolCalls.filter(x=>x.name==='execute_luau').length,5);
 assert.ok(f.maxExternal()>1,'cloud peers ran simultaneously');
 for(const p of PROVIDERS)for(const [phase,cap] of Object.entries(REVIEW_CAPS))assert.ok(job.modelUsage.peerReviews[p][phase]<=cap);
 assert.ok(!JSON.stringify(job).includes(KEY));assert.ok(!JSON.stringify(job).includes(SAMPLE));
});
test('opt-in shares limited reference frames with Codex/Claude/OpenRouter alone; others discuss text',async()=>{
 const f=mock(),job={controller:new AbortController()};
 await runTeam(job,{folder:'.',references:[{type:'video',name:'Sample',path:'mock'}],planOnly:true,providerConfig:{providers:PROVIDERS,openrouterKey:KEY,shareReferenceFrames:true}},f.deps);
 const visual=f.events.filter(x=>x.type==='image-peer');
 assert.ok(visual.some(x=>x.p==='codex'));assert.ok(visual.some(x=>x.p==='openrouter'));assert.ok(visual.some(x=>x.p==='claude'));
 assert.ok(visual.every(x=>['codex','claude','openrouter'].includes(x.p)&&x.count<=2));
 assert.ok(job.collaboration.some(x=>x.mode==='frames'));
 assert.ok(job.collaboration.filter(x=>x.provider==='gemini'||x.provider==='deepseek').every(x=>x.mode==='text'));
 assert.equal(f.toolCalls.filter(x=>x.name==='execute_luau').length,0);
});
test('failed vision attempt does not resend frames or stop remaining text participation',async()=>{
 let vision=0,text=0;const status={};const t=createProviderTeam({providers:['codex'],shareReferenceFrames:true},{model:'qwen',models:[]},{accountCheck:async()=>true,cliVisionChat:async()=>{vision++;throw Error('vision unsupported');},cliChat:async()=>{text++;return {content:'text works'};}},new AbortController().signal,(p,s)=>status[p]=s);
 const history=[{role:'user',content:'review'}];
 assert.equal(await t.consult('codex','references',history,[SAMPLE]),null);
 const r=await t.consult('codex','references',history,[SAMPLE]);assert.equal(r.evidenceMode,'text');
 assert.equal(vision,1);assert.equal(text,1);
});

test('Claude vision uses a structured streaming image input without enabling file or Studio tools',async()=>{
 const answer=await cliVisionChat('claude',[{role:'user',content:'Review sample'}],[SAMPLE],null,async(name,args,opt)=>{
  assert.equal(name,'claude');assert.ok(args.includes('--input-format')&&args.includes('stream-json')&&args.includes('--tools=')&&args.includes('--strict-mcp-config'));
  const envelope=JSON.parse(opt.input);assert.equal(envelope.type,'user');assert.equal(envelope.message.content[1].source.data,SAMPLE);assert.equal(envelope.message.content[1].source.media_type,'image/png');
  return {code:0,stdout:JSON.stringify({type:'result',subtype:'success',is_error:false,result:'{"content":"Visual sample","calls":[]}'})+'\n',stderr:''};
 });assert.equal(answer.content,'Visual sample');
});
