'use strict';
// Local setup orchestration. Only explicit selected providers and fixed
// official installer/login commands are allowed. No agent-generated commands.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {launch,executable}=require('./optional-tools');
const {LABELS,normalizeProviders,accountEnv,accountCheck,cliChat,selectDeepSeek}=require('./team-providers');
const {freeChat,validKey}=require('./free-models');
const local=require('./local-agent');
const CLI=['codex','claude','gemini'];
const DEEP_MODEL='deepseek-r1:8b';
const PROBE=[{role:'system',content:'This is a minimal connectivity test, not a game task. No tools, no files.'},{role:'user',content:'Reply READY. Return the response as requested by the client protocol.'}];
function abort(signal){if(signal?.aborted)throw new Error('Keskeytetty.');}
function setupEnv(name){return accountEnv(name);}
async function version(name,signal,runner=launch){
 try{const r=await runner(name,['--version'],{signal,env:setupEnv(name),timeout:20000});return r.code===0;}
 catch(e){abort(signal);return false;}
}
function npmArgs(name,env=process.env,platform=process.platform){
 const pkgs={codex:'@openai/codex',gemini:'@google/gemini-cli',claude:'@anthropic-ai/claude-code@latest'};
 if(!pkgs[name])throw new Error('Tuntematon npm-asennus.');
 return ['install','--global','--registry=https://registry.npmjs.org','--no-audit','--no-fund',...(platform==='win32'&&env.APPDATA?['--prefix',path.join(env.APPDATA,'npm')]:[]),pkgs[name]];
}
function installSpec(name,platform=process.platform){
 if(!CLI.includes(name))throw new Error('Tuntematon asennus.');
 if(platform!=='win32')throw new Error('Automaattinen CLI-asennus on tässä versiossa Windowsille.');
 // The user's existing Node/npm installation supplies the user-scope official CLI packages.
 return {tool:'npm',args:npmArgs(name,process.env,platform)};
}
async function installCli(name,signal,runner=launch,platform=process.platform){
 const {tool,args}=installSpec(name,platform);
 let installed=false;
 try{await runner(tool,args,{signal,timeout:15*60*1000,env:setupEnv(tool)});abort(signal);installed=await version(name,signal,runner);}
 catch(e){abort(signal);}
 if(!installed&&name==='claude'){
  // Official WinGet fallback only after verifying the npm path did not install it.
  try{
   await runner('winget',['install','--id','Anthropic.ClaudeCode','--exact','--source','winget','--scope','user','--no-upgrade','--accept-package-agreements','--accept-source-agreements','--disable-interactivity','--silent'],{signal,timeout:15*60*1000,env:setupEnv('winget')});
   abort(signal);installed=await version(name,signal,runner);
  }catch(e){abort(signal);}
 }
 if(!installed)throw new Error(LABELS[name]+' asennus ei onnistunut tai CLI ei löydy vielä. Tarkista Node.js/npm'+(name==='claude'?' tai WinGet':'')+', internetyhteys ja tarvittaessa käynnistä Workbench uudelleen.');
 return true;
}
async function openLogin(name,signal,runner=launch,platform=process.platform){
 if(platform!=='win32'||!CLI.includes(name))throw new Error('Kirjautumisikkunan automaattinen avaaminen on saatavilla Windowsissa.');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workbench-login-'));
 try{
  let args,nameHelp;
  if(name==='codex'){args=['login'];nameHelp='Sign in with ChatGPT in the browser. The window closes after login.';}
  if(name==='claude'){args=['auth','login'];nameHelp='Sign in with your Claude account, not Console API billing. The window closes after login.';}
  if(name==='gemini'){
   const config=path.join(dir,'.gemini');fs.mkdirSync(config);fs.writeFileSync(path.join(config,'settings.json'),JSON.stringify({
    tools:{core:['workbench_no_local_tools'],allowed:[]},mcp:{allowed:['workbench_no_mcp_servers']},
    security:{disableYoloMode:true,auth:{selectedType:'oauth-personal',enforcedType:'oauth-personal'}},general:{enableAutoUpdate:false}
   }));
   args=['--skip-trust','--approval-mode','plan','--allowed-mcp-server-names','workbench_no_mcp_servers','--extensions','none'];
   nameHelp='Sign in with your personal Google account. When Gemini is ready, type /quit to close this window.';
  }
  // Start a real visible Windows terminal and wait. Login credentials/URLs
  // are not piped back into Workbench's job log.
  const spec=Buffer.from(JSON.stringify({exe:executable(name),args,help:nameHelp}),'utf8').toString('base64');
  const script=`$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${spec}')) | ConvertFrom-Json; Write-Host $s.help; $a=@($s.args); & $s.exe @a; exit $LASTEXITCODE`;
  const encoded=Buffer.from(script,'utf16le').toString('base64');
  const outer=`$p=Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoLogo','-NoProfile','-EncodedCommand','${encoded}') -WorkingDirectory (Get-Location).Path -WindowStyle Normal -PassThru -Wait; exit $p.ExitCode`;
  const result=await runner('powershell',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(outer,'utf16le').toString('base64')],{cwd:dir,signal,env:setupEnv(name),timeout:10*60*1000});
  abort(signal);
  return result.code===0;
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
async function openRouterStatus(key,signal,fetchImpl=fetch){
 if(!validKey(key))throw new Error('OpenRouter-avain puuttuu. Luo uusi ilmainen avain ja syötä se paikalliseen sovellukseen.');
 const controller=new AbortController(),cancel=()=>controller.abort();
 if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
 const timer=setTimeout(cancel,20000);
 try{
  const r=await fetchImpl('https://openrouter.ai/api/v1/key',{headers:{Authorization:'Bearer '+key},redirect:'error',signal:controller.signal});
  if(!r.ok)throw new Error(r.status===401||r.status===403?'OpenRouter-avain ei kelvannut tai se on poistettu.':'OpenRouter-avaimen tarkistus epäonnistui (HTTP '+r.status+').');
  const data=(await r.json()).data;
  if(!data||typeof data!=='object')throw new Error('OpenRouter ei palauttanut avaimen tilaa.');
  const remaining=data.free_model_daily_requests?.remaining;
  return {remaining:Number.isFinite(remaining)?remaining:null};
 }catch(e){abort(signal);if(e.name==='AbortError'||e.name==='TypeError')throw new Error('OpenRouter-avaimen tarkistus aikakatkaistiin tai yhteys epäonnistui.');throw e;}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
function safeDetail(error){
 if(error?.name==='FreeModelError')return error.code===429?'OpenRouterin ilmainen kiintiö on täynnä.':error.code===401||error.code===403?'OpenRouter-avain ei kelvannut.':error.code===402||error.code==='cost'?'OpenRouterille ei löytynyt varmasti maksutonta reittiä.':'OpenRouterin maksuton testipyyntö epäonnistui.';
 const s=String(error?.message||'');return ['Tuntematon','Automaattinen','Asennus','OpenRouter','Codex','Claude','Gemini','DeepSeek','Qwen','Ollama','Kirjautumisikkunan'].some(x=>s.startsWith(x))?s.slice(0,250):'Käyttöönotto epäonnistui. Tarkista palvelun asennus, yhteys tai tili.';}
async function prepareProviders(config,{signal,onStatus=()=>{},deps=local,platform=process.platform}={}){
 const selected=normalizeProviders(config.providers);
 const runner=deps.setupRunner||launch,checkAccount=deps.accountCheck||accountCheck,probe=deps.setupProbe||deps.cliChat||cliChat;
 const login=deps.openLogin||((p,s)=>openLogin(p,s,runner,platform));
 const status=deps.status||local.status,results={};
 function mark(p,state,detail){
  results[p]={label:LABELS[p],status:state,detail};onStatus(p,state,detail);
 }
 async function protectedTask(p,fn){
  try{abort(signal);await fn();abort(signal);}
  catch(e){abort(signal);mark(p,'unavailable',safeDetail(e));}
 }
 const qwen=await status();abort(signal);
 const localProbe=deps.ollamaChat||local.ollamaChat;
 if(!qwen.available){mark('qwen','unavailable','Qwen/Ollama ei vastaa. Käynnistä Ollama ja varmista Qwen-malli.');return results;}
 await protectedTask('qwen',async()=>{
   mark('qwen','checking','Testataan paikallinen '+qwen.model+'.');
   const a=await localProbe(PROBE,[],qwen.model,signal);abort(signal);
   if(!a?.content?.trim())throw new Error('Qwen ei vastannut testipyyntöön.');
   mark('qwen','ready','Paikallinen '+qwen.model+' vastasi testiin.');
 });
 if(results.qwen.status!=='ready')return results; // Qwen is required to decode the references.
 for(const p of selected.filter(p=>p!=='qwen'))mark(p,'waiting','Odottaa automaattista valmistelua.');
 const tasks=[];
 // Download may run while the user is completing login in a separate window.
 if(selected.includes('deepseek'))tasks.push(protectedTask('deepseek',async()=>{
   let existing=selectDeepSeek((await status()).models);
   if(!existing){
    let last=-10;mark('deepseek','installing','Ladataan '+DEEP_MODEL+' (noin 5,2 Gt).');
    const r=await runner('ollama',['pull',DEEP_MODEL],{signal,env:setupEnv('ollama'),timeout:45*60*1000,onProgress:chunk=>{
      const matches=[...chunk.matchAll(/\b(\d{1,3})\s*%/g)];const pct=Number(matches.at(-1)?.[1]);
      if(Number.isFinite(pct)&&pct<=100&&pct>=last+10){last=pct;mark('deepseek','installing','Ladataan paikallista mallia: '+pct+' % (latauskerroksen etenemä).');}
    }});
    abort(signal);
    existing=selectDeepSeek((await status()).models);
    if(!existing)throw new Error('DeepSeek-mallia ei saatu ladattua. Tarkista Ollama, levytila ja internetyhteys.');
   }
   mark('deepseek','checking','Testataan paikallinen '+existing+'.');
   const a=await localProbe(PROBE,[],existing,signal);abort(signal);
   if(!a?.content?.trim())throw new Error('DeepSeek on asennettu, mutta ei vastannut testipyyntöön.');
   mark('deepseek','ready','Paikallinen '+existing+' vastasi testiin.');
 }));
 // Key validation and a minimal free-only call establish the route before reference analysis.
 if(selected.includes('openrouter'))tasks.push(protectedTask('openrouter',async()=>{
   const key=config.openrouterKey;
   if(!validKey(key))throw new Error('OpenRouter-avain puuttuu. Luo ilmainen avain ja syötä se sovellukseen.');
   mark('openrouter','checking','Tarkistetaan API-avain ja maksuton mallireitti.');
   const info=await (deps.openRouterStatus||openRouterStatus)(key,signal);abort(signal);
   if(info.remaining===0)throw new Error('OpenRouterin ilmainen päiväkohtainen kiintiö on täynnä.');
   const r=await (deps.freeChat||freeChat)(PROBE,[],key,signal);
   if(!r?.content?.trim())throw new Error('OpenRouterin maksuton testipyyntö ei vastannut.');
   mark('openrouter','ready','Maksuton testipyyntö onnistui'+(info.remaining===null?'.':'; ennen testiä '+info.remaining+' ilmaista pyyntöä jäljellä.'));
 }));
 // CLI installations/logins are sequential: avoid competing npm changes and
 // multiple interactive login windows. Existing working tools are not reinstalled.
 tasks.push((async()=>{
  for(const p of CLI.filter(x=>selected.includes(x))){
   await protectedTask(p,async()=>{
    mark(p,'checking','Tarkistetaan asennus ja käyttäjätili.');
    let fresh=false;
    if(!await version(p,signal,runner)){
     mark(p,'installing','Asennetaan '+LABELS[p]+' virallisesta paketista.');
     await installCli(p,signal,runner,platform);fresh=true;
    }
    const signIn=async()=>{
      mark(p,'login',p==='gemini'?'Kirjautumisikkuna: valitse henkilökohtainen Google-tili, kirjoita sitten /quit.':'Kirjaudu avautuvassa ikkunassa omalle '+(p==='codex'?'ChatGPT':'Claude')+'-tilillesi.');
      const ok=await login(p,signal);abort(signal);
      if(!ok)throw new Error(LABELS[p]+': kirjautumista ei voitu viimeistellä.');
    };
    let logged=false;
    if(p==='gemini'){
      // Gemini's --version does not prove OAuth is available.
      if(fresh){await signIn();logged=true;}
    }else if(!await checkAccount(p,signal,runner)){
      await signIn();logged=true;
      if(!await checkAccount(p,signal,runner))throw new Error(LABELS[p]+': tuettu tilikirjautuminen puuttuu. Erillistä maksullista API-avainta ei käytetä.');
    }
    mark(p,'checking','Testataan mallivastaus ilman projektitietoja.');
    let answer;
    try{answer=await probe(p,PROBE,[],signal,runner);}
    catch(e){
      abort(signal);
      if(p==='gemini'&&!logged&&!['quota','cli-version'].includes(e?.code)){
        await signIn();logged=true;mark(p,'checking','Testataan Google-kirjautumisen jälkeen.');
        answer=await probe(p,PROBE,[],signal,runner);
      }else if(e?.code==='quota')throw new Error(LABELS[p]+': käyttökiintiö tai palvelun kapasiteetti ei riitä.');
      else throw new Error(LABELS[p]+': CLI on asennettu, mutta mallin testipyyntö epäonnistui. Tarkista tili tai CLI-versio.');
    }
    if(!answer?.content?.trim())throw new Error(LABELS[p]+': mallin testipyyntö ei palauttanut vastausta.');
    mark(p,'ready','Käyttäjätili ja mallivastaus varmennettu.');
   });
  }
 })());
 // All preparation subprocesses are drained before building or cancelling.
 await Promise.allSettled(tasks);abort(signal);
 return results;
}
module.exports={prepareProviders,openRouterStatus,openLogin,installSpec,npmArgs,installCli,version};
