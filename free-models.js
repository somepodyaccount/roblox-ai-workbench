'use strict';
// Fixed official endpoint and free-only router. Never accept arbitrary model,
// provider, endpoint, paid fallback, or add-on from the browser/model.
const {referenceImages}=require('./reference-media');
const ENDPOINT='https://openrouter.ai/api/v1/chat/completions';
const MODEL='openrouter/free';
class FreeModelError extends Error{constructor(message,code){super(message);this.name='FreeModelError';this.code=code;}}
function validKey(key){return typeof key==='string'&&key.length>=20&&key.length<=300&&/^[-A-Za-z0-9_.]+$/.test(key);}
function apiMessages(history,allowReferenceImages=false){
  const messages=[];let pending=[];
  for(const [i,m] of history.entries()){
    if(m.images?.length){
      if(!allowReferenceImages||m.role!=='user')throw new FreeModelError('Kuva-aineisto käsitellään vain Ollamassa.','local-media');
      const frames=referenceImages(m.images);
      if(!frames.length||frames.length!==m.images.length)throw new FreeModelError('Viiteruudut eivät kelvanneet.','media');
      messages.push({role:'user',content:[{type:'text',text:String(m.content||'')},...frames.map(f=>({type:'image_url',image_url:{url:'data:'+f.mime+';base64,'+f.data}}))]});
      continue;
    }
    if(m.role==='assistant'&&Array.isArray(m.tool_calls)&&m.tool_calls.length){
      pending=m.tool_calls.map((c,j)=>({id:c.id||`call_${i}_${j}`,type:'function',function:{name:c.function.name,arguments:typeof c.function.arguments==='string'?c.function.arguments:JSON.stringify(c.function.arguments||{})}}));
      messages.push({role:'assistant',content:String(m.content||''),tool_calls:pending});
    }else if(m.role==='tool'){
      const id=m.tool_call_id||pending[0]?.id;
      if(!id)throw new FreeModelError('Työkaluvastauksen tunniste puuttuu.','history');
      pending=pending.filter(c=>c.id!==id);
      messages.push({role:'tool',tool_call_id:id,content:String(m.content||'')});
    }else if(['system','user','assistant'].includes(m.role))messages.push({role:m.role,content:String(m.content||'')});
  }
  if(pending.length)throw new FreeModelError('Työkaluhistoria jäi kesken.','history');
  return messages;
}
function ollamaMessages(history){
  return history.map(m=>{
    const {tool_call_id,...copy}=m;
    if(Array.isArray(copy.tool_calls))copy.tool_calls=copy.tool_calls.map(c=>({function:{name:c.function?.name,arguments:typeof c.function?.arguments==='string'?JSON.parse(c.function.arguments):c.function?.arguments||{}}}));
    return copy;
  });
}
async function freeChat(history,tools,key,signal,fetchImpl=fetch,allowReferenceImages=false){
  if(allowReferenceImages&&tools.length)throw new FreeModelError('Kuvakatselmointi ei saa käyttää Studio-työkaluja.','media');
  if(!validKey(key))throw new FreeModelError('OpenRouter-avain puuttuu tai on virheellinen.','key');
  const messages=apiMessages(history,allowReferenceImages);
  const local=new AbortController();
  const cancel=()=>local.abort();
  if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
  const timer=setTimeout(cancel,90000);
  try{
    const body={model:MODEL,messages,stream:false,max_tokens:4096,temperature:0.2,provider:{require_parameters:true,max_price:{prompt:0,completion:0,request:0}}};
    if(tools.length){body.tools=tools;body.tool_choice='auto';}
    const r=await fetchImpl(ENDPOINT,{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:local.signal});
    if(!r.ok){
      const code=r.status;
      throw new FreeModelError(code===429?'Ilmaisen palvelun käyttöraja täyttyi.':code===401||code===403?'OpenRouter-kirjautuminen tai avain ei kelvannut.':code===402?'Ilmaista reittiä ei saatu ilman maksua.':`Ilmainen palvelu ei vastannut onnistuneesti (HTTP ${code}).`,code);
    }
    const data=await r.json();
    if(Number(data.usage?.cost||0)>0)throw new FreeModelError('Palvelu ilmoitti nollahinnasta poikkeavan kustannuksen. Pilvireitti pysäytettiin.','cost');
    const m=data.choices?.[0]?.message;
    if(!m||data.error)throw new FreeModelError('Ilmainen malli ei palauttanut vastausta.','response');
    const names=new Set(tools.map(t=>t.function.name));
    const calls=(m.tool_calls||[]).map((c,i)=>{
      const name=c.function?.name;
      if(!names.has(name))throw new FreeModelError('Pilvimalli pyysi tuntematonta työkalua.','tool');
      let args;try{args=typeof c.function.arguments==='string'?JSON.parse(c.function.arguments):c.function.arguments;}catch{throw new FreeModelError('Pilvimallin työkaluargumentit eivät olleet JSON-muodossa.','tool');}
      if(!args||typeof args!=='object'||Array.isArray(args))throw new FreeModelError('Pilvimallin työkaluargumentit eivät kelvanneet.','tool');
      return {id:c.id||`free_call_${i}`,type:'function',function:{name,arguments:args}};
    });
    const text=typeof m.content==='string'?m.content:'';
    if(!calls.length&&!text.trim())throw new FreeModelError('Ilmainen malli palautti tyhjän vastauksen.','response');
    return {role:'assistant',content:text,...(calls.length?{tool_calls:calls}:{}),actualModel:String(data.model||MODEL).slice(0,120)};
  }catch(error){
    if(signal?.aborted)throw new Error('Keskeytetty.');
    if(error instanceof FreeModelError)throw error;
    throw new FreeModelError('Ilmainen mallipalvelu ei vastannut tai aikakatkaistiin.','network');
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
// Explicit read-only vision path. The caller must enforce separate consent.
const freeVisionChat=(history,key,signal,fetchImpl=fetch)=>freeChat(history,[],key,signal,fetchImpl,true);
module.exports={freeChat,freeVisionChat,validKey,apiMessages,ollamaMessages,FreeModelError};
