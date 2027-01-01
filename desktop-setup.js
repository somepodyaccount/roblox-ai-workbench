'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawn,execFile}=require('node:child_process');
const local=require('./local-agent');
const {launch,executable}=require('./optional-tools');
const {prepareProviders}=require('./team-setup');
const {LABELS}=require('./team-providers');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function check(signal){if(signal?.aborted)throw new Error('Keskeytetty.');}
function detached(exe,args=[],hide=true){
 const p=spawn(exe,args,{detached:true,windowsHide:hide,stdio:'ignore'});p.on('error',()=>{});p.unref();
}
async function ensureOllama(signal,log){
 let status=await local.status();check(signal);
 if(!status.available&&!Array.isArray(status.models)){
  log('Käynnistetään Ollama tarvittaessa.');
  detached(executable('ollama'),['serve']);
  for(let i=0;i<30;i++){check(signal);await sleep(1000);status=await local.status();if(Array.isArray(status.models))break;}
 }
 if(!Array.isArray(status.models))throw new Error('Ollama ei käynnistynyt. Asenna Ollama tai käynnistä sen sovellus.');
 if(!status.available){
  log('Ladataan puuttuva Qwen-malli qwen3.5:9b. Tämä voi kestää.');
  let last=-10;
  await launch('ollama',['pull','qwen3.5:9b'],{signal,timeout:60*60*1000,onProgress:chunk=>{const m=[...chunk.matchAll(/\b(\d{1,3})\s*%/g)].at(-1);const p=Number(m?.[1]);if(Number.isFinite(p)&&p>=last+10){last=p;log('Qwen-lataus: '+p+' %');}}});
  check(signal);status=await local.status();
  if(!status.available)throw new Error('Qwen-mallia ei saatu käyttöön. Tarkista levytila ja Ollama.');
 }
}
function runningStudio(){
 return new Promise(resolve=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command','if (Get-Process -Name RobloxStudioBeta -ErrorAction SilentlyContinue) { "YES" }'],{windowsHide:true,timeout:7000},(e,out)=>resolve(!e&&out.trim()==='YES')));
}
async function openStudio(log,signal){
 if(process.platform!=='win32')return;
 check(signal);if(await runningStudio()){log('Roblox Studio on jo käynnissä.');return;}
 const roots=[path.join(process.env.LOCALAPPDATA||'','Roblox','Versions'),path.join(process.env.PROGRAMFILES||'','Roblox','Versions'),path.join(process.env['PROGRAMFILES(X86)']||'','Roblox','Versions')];
 const candidates=[];
 for(const root of roots){try{for(const entry of fs.readdirSync(root)){const exe=path.join(root,entry,'RobloxStudioBeta.exe');if(fs.existsSync(exe))candidates.push({exe,mtime:fs.statSync(exe).mtimeMs});}}catch{}}
 candidates.sort((a,b)=>b.mtime-a.mtime);
 if(candidates.length){log('Avataan Roblox Studio. Valitse haluamasi place Edit-tilaan.');detached(candidates[0].exe,[],false);}
 else log('Roblox Studio -asennusta ei löytynyt. Avaa Studio Käynnistä-valikosta.');
}
async function openLocalApps(log,signal){
 await openStudio(log,signal);
 const result=await local.status();check(signal);
 if(!Array.isArray(result.models)){log('Käynnistetään asennettu Ollama.');detached(executable('ollama'),['serve']);}
 else log('Ollama vastaa paikallisesti.');
}
async function prepareDesktop(job,config,deps={}){
 const signal=job.controller.signal;const log=line=>job.output=(job.output+'\n'+line).slice(-60000);
 await (deps.openStudio||openStudio)(log,signal);await (deps.ensureOllama||ensureOllama)(signal,log);
 job.setup={};job.setupPhase='preparing';
 const result=await (deps.prepareProviders||prepareProviders)(config,{signal,onStatus:(name,status,detail)=>{job.setup[name]={label:LABELS[name],status,detail};log('['+LABELS[name]+'] '+detail);}});
 check(signal);job.setup=result;
 const failed=[...new Set(['qwen',...config.providers])].filter(p=>result[p]?.status!=='ready');
 job.setupPhase=failed.includes('qwen')||failed.length&&!config.allowPartialSetup?'blocked':'complete';
 log(job.setupPhase==='complete'?'Valmistelu valmis. Avaa oikea Roblox-place ennen rakentamista.':'Valmistelu kesken: '+failed.map(p=>LABELS[p]).join(', ')+'. Tarkista tilit tai valitse käytettävissä olevat tekijät.');
 return result;
}
function fingerprint(config){return require('node:crypto').createHash('sha256').update(JSON.stringify({providers:config.providers,openrouterKey:config.openrouterKey||''})).digest('hex');}
module.exports={prepareDesktop,fingerprint,ensureOllama,openStudio,openLocalApps};
