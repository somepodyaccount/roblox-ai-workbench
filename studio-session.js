'use strict';
// Roblox Studio's live tools/list is authoritative. Pin a single Studio instance
// and supply transport-owned targeting parameters, never let a model choose them.
const STUDIO_KEYS = ['studio_id','studioId','studioInstanceId','studio_instance_id','studioID'];
const MODEL_KEYS = ['datamodel_type','datamodelType','data_model_type','dataModelType'];
const LIST_NAMES = ['list_roblox_studios','list_studios','list_studio_instances'];
const STATE_NAMES = ['get_studio_state','get_play_state','get_studio_status'];
function textResult(r) {
  return (r?.content||[]).filter(x=>x.type==='text').map(x=>x.text).join('\n') || (r?.structuredContent!==undefined?JSON.stringify(r.structuredContent):'');
}
function badResult(r) {
  return !r||r.isError===true||r.structuredContent?.success===false||decoded(r).some(x=>x&&typeof x==='object'&&(x.success===false||x.isError===true))||/^\s*(error:|failed:|not connected)/i.test(textResult(r));
}
function decoded(r) {
  const values=[];if(r?.structuredContent!==undefined)values.push(r.structuredContent);
  for(const item of r?.content||[])if(item.type==='text'){try{values.push(JSON.parse(item.text));}catch{}}
  return values;
}
function findStudios(r) {
  const found=new Map();
  function visit(o,depth=0,fromList=false){
    if(depth>7||!o||typeof o!=='object')return;
    if(Array.isArray(o)){for(const v of o)visit(v,depth+1,true);return;}
    const raw=STUDIO_KEYS.map(k=>o[k]).find(x=>typeof x==='string'||typeof x==='number') ?? (fromList&&(o.name||o.studio_name||o.studioName||o.placeName||o.place_name||o.placeId||o.place_id)?o.id:undefined);
    if((typeof raw==='string'&&raw.trim())||typeof raw==='number'){
      const id=String(raw);found.set(id,{id,name:String(o.name??o.studio_name??o.studioName??o.placeName??o.place_name??''),placeId:o.place_id??o.placeId??null});return;
    }
    for(const [k,v] of Object.entries(o))if(['studios','instances','roblox_studios','studioInstances','studio_instances','data','result','items','connected_studios','connectedStudios'].includes(k))visit(v,depth+1,true);
  }
  for(const o of decoded(r))visit(o,0,true);
  // Some releases emit labeled plain-text IDs rather than JSON.
  if(!found.size)for(const m of textResult(r).matchAll(/(?:studio[_ ]?id|studioInstanceId|studio instance id)\s*[:=]\s*["'`]?([\w.-]+)/gi))found.set(m[1],{id:m[1],name:'',placeId:null});
  return [...found.values()];
}
function keyFor(tool,keys){const s=tool?.inputSchema||{};return keys.find(k=>Object.hasOwn(s.properties||{},k)||(s.required||[]).includes(k));}
function editValue(schema){const vals=schema?.enum||schema?.anyOf?.map(x=>x.const).filter(x=>x!==undefined)||[];if(schema?.const!==undefined)return /^edit$/i.test(String(schema.const))?schema.const:undefined;if(vals.length)return vals.find(x=>typeof x==='string'&&/^edit$/i.test(x));return 'Edit';}
function stateInfo(r){
  const values=decoded(r);const raw=textResult(r);let playing=false,editing=false;const identity={};
  function inspect(o,depth=0){if(!o||typeof o!=='object'||depth>5)return;
    for(const [k,v] of Object.entries(o)){
      const key=k.replace(/_/g,'').toLowerCase();
      if(['placeid','placename','gameid','studioid','universeid'].includes(key)&&v!==null&&typeof v!=='object')identity[key]=String(v);
      if(['isplaying','isrunning','isplaytesting','playing','running'].includes(key)&&typeof v==='boolean'){if(v)playing=true;else editing=true;}
      if(['mode','state','playstate','playstatus','studiostate','datamodeltype','status'].includes(key)&&typeof v==='string'){
        if(/^(play|playing|run|running|playtest|playtesting|simulation|client|server|paused)$/i.test(v))playing=true;
        if(/^(edit|editing|stopped|stop|idle|not playing|not running)$/i.test(v))editing=true;
      }
      if(['availabledatamodeltypes','datamodeltypes','availabledatamodels'].includes(key)&&Array.isArray(v)){
        if(v.some(x=>/^(client|server|play)$/i.test(String(x))))playing=true;
        else if(v.some(x=>/^edit$/i.test(String(x))))editing=true;
      }
      if(typeof v==='object')inspect(v,depth+1);
    }
  }
  values.forEach(o=>inspect(o));
  if(/\b(?:not (?:currently )?(?:playing|running|in play mode)|edit(?:ing)? mode|is_playing\s*[=:]\s*false)\b/i.test(raw))editing=true;
  const positive=raw.replace(/not (?:currently )?in (?:play|run|playtest) mode/gi,'').replace(/not (?:currently )?(?:playing|running)/gi,'');
  if(/\b(?:play|run|playtest) mode\b|\bis[_ ]?playing\s*[:=]\s*true\b/i.test(positive))playing=true;
  return {raw,identity,playing,editing:editing&&!playing};
}
class StudioSession {
  constructor(client,tools){this.client=client;this.rawTools=tools;this.target=null;this.identity=null;this.listTool=tools.find(t=>LIST_NAMES.includes(t.name));this.stateTool=tools.find(t=>STATE_NAMES.includes(t.name));this.tools=[];}
  async list({wait=false}={}){
    if(!this.listTool)return [];
    if((this.listTool.inputSchema?.required||[]).length)throw new Error('Studio-listaus vaatii tuntemattomia parametreja: '+this.listTool.inputSchema.required.join(', '));
    let last='';
    for(let i=0;i<(wait?7:1);i++){
      const r=await this.client.call(this.listTool.name,{});
      if(badResult(r))throw new Error('Studio-listaus epäonnistui: '+textResult(r).slice(0,600));
      const studios=findStudios(r);if(studios.length)return studios;last=textResult(r);
      if(wait&&i<6)await new Promise(resolve=>setTimeout(resolve,750));
    }
    throw new Error('Studio-listauksesta ei löytynyt avoimen Studion tunnistetta. Avaa yksi Roblox-place ja varmista MCP. Vastaus: '+last.slice(0,450));
  }
  async initialize(){
    const requiresTarget=this.rawTools.some(t=>keyFor(t,STUDIO_KEYS));
    if(this.listTool){
      const studios=await this.list({wait:true});
      if(studios.length!==1)throw new Error('Auki on '+studios.length+' Studio-instanssia. Sulje muut ja jätä vain muokattava peli auki: '+studios.map(x=>x.name||x.id).join(', '));
      this.target=studios[0];
    }else if(requiresTarget)throw new Error('Studio vaatii tunnisteen, mutta list_roblox_studios-työkalua ei löydy.');
    if(!this.stateTool)throw new Error('Studio-tilan lukutyökalu puuttuu. Käytettävissä: '+this.rawTools.map(t=>t.name).join(', '));
    this.tools=this.rawTools.map(t=>{
      const s=t.inputSchema||{type:'object',properties:{}}, properties={...s.properties};
      const hidden=[keyFor(t,STUDIO_KEYS),keyFor(t,MODEL_KEYS)].filter(Boolean);
      hidden.forEach(k=>delete properties[k]);
      return {...t,name:t===this.stateTool?'get_studio_state':t.name,inputSchema:{...s,properties,required:(s.required||[]).filter(k=>!hidden.includes(k))}};
    });
    if(!this.tools.some(t=>['execute_luau','multi_edit'].includes(t.name)))throw new Error('Studio MCP ei tarjoa muokkaustyökaluja.');
    await this.checkPlace();
    return this;
  }
  async call(name,args={},runtime=false){
    const t=name==='get_studio_state'?this.stateTool:this.rawTools.find(x=>x.name===name);
    if(!t)throw new Error('MCP-työkalu puuttuu: '+name);
    const bound={...args},sk=keyFor(t,STUDIO_KEYS),mk=keyFor(t,MODEL_KEYS);
    for(const k of [...STUDIO_KEYS,...MODEL_KEYS])delete bound[k];
    if(sk){if(!this.target)throw new Error('Studio-tunniste puuttuu.');bound[sk]=t.inputSchema?.properties?.[sk]?.type==='number'?Number(this.target.id):this.target.id;}
    if(mk){const spec=t.inputSchema?.properties?.[mk];const v=runtime&&name==='get_console_output'?(spec?.enum?.find(x=>/^server$/i.test(String(x)))||spec?.enum?.find(x=>/^client$/i.test(String(x)))||editValue(spec)):editValue(spec);if(v===undefined)throw new Error('Työkalu ei tue Edit-datamallia: '+name);bound[mk]=v;}
    const missing=(t.inputSchema?.required||[]).filter(k=>bound[k]===undefined);
    if(missing.length)return {isError:true,content:[{type:'text',text:'Pakolliset parametrit puuttuvat: '+missing.join(', ')}]};
    return this.client.call(t.name,bound);
  }
  async checkPlace(){
    if(this.target&&this.listTool){
      const studios=await this.list();const match=studios.find(s=>s.id===this.target.id);
      if(!match||String(match.placeId??'')!==String(this.target.placeId??'')||match.name!==this.target.name)throw new Error('Valittu Studio-place vaihtui tai suljettiin. Työ pysäytettiin.');
    }
    const r=await this.call('get_studio_state');if(badResult(r)||!textResult(r))throw new Error('Studio-tilan lukeminen epäonnistui: '+textResult(r).slice(0,600));
    const info=stateInfo(r);if(info.playing)throw new Error('Studio on Play-tilassa. Pysäytä playtest ensin.');
    // Explicit Edit targeting protects newer tools; legacy tools still require positive edit evidence.
    const writes=this.rawTools.filter(t=>['execute_luau','multi_edit'].includes(t.name));
    if(!info.editing&&!writes.every(t=>keyFor(t,MODEL_KEYS)&&editValue(t.inputSchema?.properties?.[keyFor(t,MODEL_KEYS)])!==undefined))throw new Error('Edit-tilaa ei voitu vahvistaa. Studio vastasi: '+info.raw.slice(0,500));
    if(this.identity)for(const [k,v] of Object.entries(this.identity))if(info.identity[k]!==v)throw new Error('Studio-placen tunniste muuttui. Työ pysäytettiin.');
    if(!this.identity)this.identity=info.identity;
    return info.raw;
  }
  close(){this.client.close();}
}
module.exports={StudioSession,findStudios,stateInfo,textResult,badResult};
