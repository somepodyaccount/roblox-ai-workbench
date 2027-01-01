const {test}=require('node:test');
const assert=require('node:assert/strict');
const {StudioSession,findStudios,stateInfo}=require('./studio-session');
const {mcpStatus}=require('./local-agent');
const {runTeam}=require('./team-agent');
const json=o=>({content:[{type:'text',text:JSON.stringify(o)}]});
const schema=(name,props={},required=Object.keys(props))=>({name,inputSchema:{type:'object',properties:props,required}});
const target={studio_id:{type:'string'}},model={datamodel_type:{type:'string',enum:['Edit','Client','Server']}};
const tools=[schema('list_roblox_studios'),schema('get_studio_state',target),schema('search_game_tree',{...target,...model}),schema('execute_luau',{...target,...model,code:{type:'string'}}),schema('multi_edit',{...target,...model}),schema('start_stop_play',{...target,action:{type:'string',enum:['start','stop']}}),schema('get_console_output',target)];
function fixture({multiple=false,playing=false,change=false,withPlay=false}={}){
 let listCount=0,calls=[],closed=false;
 const client={initialize:async()=>withPlay?tools:tools.filter(t=>!['start_stop_play','get_console_output'].includes(t.name)),call:async(name,args)=>{
   calls.push({name,args});
   if(name==='list_roblox_studios'){listCount++;return json({studios:multiple?[{studio_id:'id-1',name:'Test',place_id:7},{studio_id:'id-2',name:'Test2',place_id:8}]:[{studio_id:change&&listCount>2?'id-2':'id-1',name:'Test',place_id:7}]});}
   assert.equal(args.studio_id,'id-1',name);
   if(name==='get_studio_state')return json({play_state:playing?'Playing':'Stopped',available_datamodel_types:playing?['Client','Server']:['Edit']});
   if(['search_game_tree','execute_luau','multi_edit'].includes(name))assert.equal(args.datamodel_type,'Edit');
   return json({success:true,result:'OK'});
 },close(){closed=true;}};
 return {client,calls,closed:()=>closed};
}
test('new MCP: required studio_id and Edit datamodel are bound even if model supplies another target',async()=>{
 const f=fixture(),session=await new StudioSession(f.client,await f.client.initialize()).initialize();
 assert.equal(session.target.id,'id-1');assert.deepEqual(session.tools.find(t=>t.name==='execute_luau').inputSchema.required,['code']);
 await session.call('execute_luau',{studio_id:'untrusted',datamodel_type:'Server',code:'return 1'});
 assert.deepEqual(f.calls.at(-1),{name:'execute_luau',args:{studio_id:'id-1',datamodel_type:'Edit',code:'return 1'}});
});
test('multiple Studios are rejected before writes',async()=>{const f=fixture({multiple:true});await assert.rejects(new StudioSession(f.client,await f.client.initialize()).initialize(),/2 Studio-instanssia/);assert.equal(f.calls.length,1);});
test('play mode is rejected',async()=>{const f=fixture({playing:true});await assert.rejects(new StudioSession(f.client,await f.client.initialize()).initialize(),/Play-tilassa/);});
test('a replaced place is rejected before modification',async()=>{const f=fixture({change:true}),s=await new StudioSession(f.client,await f.client.initialize()).initialize();await assert.rejects(s.checkPlace(),/vaihtui/);assert.equal(f.calls.some(c=>c.name==='execute_luau'),false);});
test('legacy tool without studio id continues to use empty state args',async()=>{
 const c={call:async(name,args)=>{assert.deepEqual(args,{});return {content:[{type:'text',text:'Edit mode, place Test'}]};},close(){}};
 const s=await new StudioSession(c,[schema('get_studio_state'),schema('execute_luau')]).initialize();assert.equal(s.target,null);
});
test('status retains actual tools and transport connected on ambiguous place',async()=>{
 const f=fixture({multiple:true});
 const status=await mcpStatus('.', {status:async()=>({available:true}),openMcp:name=>name==='Roblox_Studio'?f.client:{initialize:async()=>[schema('get_scene_info')],close(){}}});
 assert.equal(status.roblox.connected,true);assert.equal(status.roblox.available,false);assert.equal(status.robloxTaskReady,false);assert.ok(status.roblox.toolNames.includes('get_studio_state'));assert.ok(f.closed());
});
test('status fixes the prior false-negative for required studio_id',async()=>{
 const f=fixture();const s=await mcpStatus('.', {status:async()=>({available:true}),openMcp:name=>name==='Roblox_Studio'?f.client:{initialize:async()=>[schema('get_scene_info')],close(){}}});
 assert.equal(s.roblox.available,true);assert.equal(s.robloxTaskReady,true);assert.equal(s.roblox.studio.id,'id-1');
});
test('parse Studio IDs from structured and labeled output',()=>{
 assert.equal(findStudios({structuredContent:{instances:[{studioId:'abc',placeName:'A'}]}})[0].id,'abc');
 assert.equal(findStudios({content:[{type:'text',text:'Studio ID: abc-123'}]})[0].id,'abc-123');
 assert.equal(stateInfo(json({is_playing:false})).editing,true);
 assert.equal(stateInfo(json({is_playing:true})).playing,true);
});
test('full team path uses modern targeting, optional review only when opted in',async()=>{
 const f=fixture(),job={controller:new AbortController()},reviews=[];
 const deps={status:async()=>({available:true,model:'fake'}),openMcp:()=>f.client,
 reviewPlan:async(name,plan)=>{reviews.push(name);return 'Use server validation.';},
 ollamaChat:async(messages,defs)=>{
   if(!defs.length)return {content:'Plan text'};
   if(messages.some(m=>m.role==='tool'))return {content:'Inspected and implemented.'};
   const build=/Your role: (world|gameplay|ui|vfx)\b/.test(messages[1].content);
   return {tool_calls:[{function:{name:build?'execute_luau':'search_game_tree',arguments:build?{code:'return 1'}:{}}}]};
 }};
 await runTeam(job,{folder:'.',goal:'Original game',reviewers:['claude']},deps);
 assert.deepEqual(reviews,['claude']);assert.equal(f.calls.filter(c=>c.name==='execute_luau').length,4);assert.ok(f.closed());
});
test('no target or state tool fails honestly, never fabricates readiness',async()=>{
 const c={call:async()=>{throw Error('must not call');}};
 await assert.rejects(new StudioSession(c,[schema('execute_luau',target)]).initialize(),/list_roblox_studios/);
});
test('model-independent playtest start/stop and console work with modern target',async()=>{
 const f=fixture({withPlay:true}),job={controller:new AbortController()};
 const deps={status:async()=>({available:true,model:'fake'}),openMcp:()=>f.client,
 ollamaChat:async(messages,defs)=>{
   if(!defs.length)return {content:'Plan'};
   if(messages.some(m=>m.role==='tool'))return {content:'Report'};
   const build=/Your role: (world|gameplay|ui|vfx)\b/.test(messages[1].content);
   return {tool_calls:[{function:{name:build?'execute_luau':'search_game_tree',arguments:build?{code:'return 1'}:{}}}]};
 }};
 await runTeam(job,{folder:'.',goal:'Original game'},deps);
 assert.deepEqual(f.calls.filter(c=>c.name==='start_stop_play').map(c=>c.args),[{studio_id:'id-1',action:'start'},{studio_id:'id-1',action:'stop'}]);
 assert.ok(f.calls.some(c=>c.name==='get_console_output'&&c.args.studio_id==='id-1'));
 assert.ok(f.closed());
});

test('captured Studio target protects against place changes during preparation',async()=>{const f=fixture(),job={controller:new AbortController()};await assert.rejects(runTeam(job,{folder:'.',goal:'Original game',expectedStudio:{id:'different',name:'Test',placeId:8}},{status:async()=>({available:true,model:'qwen',models:[]}),openMcp:()=>f.client}),/vaihtui valmistelun aikana/);assert.ok(f.closed());assert.equal(f.calls.some(c=>['execute_luau','multi_edit'].includes(c.name)),false);});
