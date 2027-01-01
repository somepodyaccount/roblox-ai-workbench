'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {openMcp}=require('./local-agent');
const {StudioSession}=require('./studio-session');
test('real stdio JSON-RPC transport: list, bind studio_id, inspect and write to fake server',async()=>{
 const code=`
 const readline=require('node:readline');
 const schema=(name,properties={})=>({name,inputSchema:{type:'object',properties,required:Object.keys(properties)}});
 const target={studio_id:{type:'string'}},model={datamodel_type:{type:'string',enum:['Edit','Client','Server']}};
 readline.createInterface({input:process.stdin}).on('line',line=>{
   const q=JSON.parse(line);if(q.id===undefined)return;let result;
   if(q.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'fake',version:'1'}};
   else if(q.method==='tools/list')result=q.params.cursor?{tools:[schema('execute_luau',{...target,...model,code:{type:'string'}})]}:{tools:[schema('list_roblox_studios'),schema('get_studio_state',target)],nextCursor:'page2'};
   else if(q.method==='tools/call'){
     const {name,arguments:a}=q.params;let data;
     if(name==='list_roblox_studios')data={studios:[{id:'pinned',name:'Test',placeId:0}]};
     else if(a.studio_id!=='pinned')data={success:false,error:'wrong studio'};
     else if(name==='get_studio_state')data={isPlaying:false,mode:'Edit'};
     else if(name==='execute_luau')data={success:a.datamodel_type==='Edit'&&a.code==='return 1'};
     result={content:[{type:'text',text:JSON.stringify(data)}],isError:data.success===false};
   }
   process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n');
 });
 `;
 const client=openMcp('test',__dirname,{command:process.execPath,args:['-e',code]});
 try{
   const tools=await client.initialize();assert.equal(tools.length,3);
   const studio=await new StudioSession(client,tools).initialize();assert.equal(studio.target.id,'pinned');
   const res=await studio.call('execute_luau',{code:'return 1',studio_id:'wrong',datamodel_type:'Server'});
   assert.equal(res.isError,false);assert.equal(JSON.parse(res.content[0].text).success,true);
 }finally{client.close();}
});
