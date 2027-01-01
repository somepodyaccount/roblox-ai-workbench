const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const localAgent = require('./local-agent');
const { runTeam } = require('./team-agent');
const { inspectTools } = require('./optional-tools');
const { validKey } = require('./free-models');
const {readTeamConfig}=require('./team-providers');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 4317);
const ROOT = __dirname;
const NATIVE_TOKEN=process.env.WORKBENCH_NATIVE_TOKEN||'';
const {prepareDesktop,fingerprint,openLocalApps}=require('./desktop-setup');
let nativeReady=null;
const VERSION = require('./package.json').version;
const INSTANCE = process.env.WORKBENCH_LAUNCH_ID || crypto.randomUUID();
const jobs = new Map();
const runningJob = () => [...jobs.values()].find(j => ['running','cancelling'].includes(j.state));
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
function toolPath(name) {
  if (name === 'uv' && process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const root = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    try {
      const pkg = fs.readdirSync(root).filter(entry => entry.toLowerCase().startsWith('astral-sh.uv_')).sort().reverse();
      for (const entry of pkg) { const executable = path.join(root, entry, 'uv.exe'); if (fs.existsSync(executable)) return executable; }
    } catch {}
  }
  if (name === 'codex' && process.env.APPDATA) {
    const installed = path.join(process.env.APPDATA, 'npm', 'codex.cmd');
    if (fs.existsSync(installed)) return installed;
  }
  if (name === 'claude' && process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const installed = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages', 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe', 'claude.exe');
    if (fs.existsSync(installed)) return installed;
  }
  return name;
}
const uvExecutable = toolPath('uv');
if (path.isAbsolute(uvExecutable) && process.env.PATH) {
  const uvDirectory = path.dirname(uvExecutable);
  if (!process.env.PATH.split(path.delimiter).some(entry => entry.toLowerCase() === uvDirectory.toLowerCase())) process.env.PATH = `${uvDirectory}${path.delimiter}${process.env.PATH}`;
}
function safeSlug(input) {
  const slug = String(input || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return slug || 'idea-app';
}
function referencePaths(folder, references) {
  const base = path.resolve(folder, '.agent-workbench', 'references') + path.sep;
  if (!Array.isArray(references)) return [];
  return references.filter(item => item.type !== 'video').map(item => {
    const file = path.resolve(String(item.path || ''));
    if (!file.startsWith(base) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error('Viitekuvat pitää ladata sovelluksen kautta tähän projektiin.');
    return file;
  }).slice(0, 8);
}
function referenceVideoPaths(folder, references) {
  const base = path.resolve(folder, '.agent-workbench', 'videos') + path.sep;
  if (!Array.isArray(references)) return [];
  return references.filter(item => item.type === 'video').map(item => {
    const file = path.resolve(String(item.path || ''));
    if (!file.startsWith(base) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error('Videoviite pitää lisätä sovelluksen kautta tähän projektiin.');
    return file;
  }).slice(0, 8);
}
function runNative(executable, args, cwd) {
  const spec = Buffer.from(JSON.stringify({ executable: toolPath(executable), args, cwd }), 'utf8').toString('base64');
  const script = `$ProgressPreference='SilentlyContinue'; $j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${spec}')); $s=ConvertFrom-Json -InputObject $j; Push-Location -LiteralPath $s.cwd; try { & $s.executable @($s.args) 2>&1 | ForEach-Object { [Console]::Out.WriteLine($_) }; exit $LASTEXITCODE } finally { Pop-Location }`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const job = { id: crypto.randomUUID(), stage: 'connect', state: 'running', output: '', exitCode: null };
  jobs.set(job.id, job);
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', encoded], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  job.child = child;
  const add = chunk => { job.output = (job.output + chunk.toString()).slice(-20000); };
  child.stdout.on('data', add); child.stderr.on('data', add);
  child.on('error', err => { job.state = 'error'; job.output += `\nKäynnistys epäonnistui: ${err.message}`; });
  child.on('close', code => { job.exitCode = code; if (job.state === 'running') job.state = code === 0 ? 'done' : 'error'; });
  return job;
}

function captureNative(executable, args, cwd, timeoutMs = 12000) {
  return new Promise(resolve => {
    const spec = Buffer.from(JSON.stringify({ executable: toolPath(executable), args, cwd }), 'utf8').toString('base64');
    const script = `$ProgressPreference='SilentlyContinue'; $j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${spec}')); $s=ConvertFrom-Json -InputObject $j; Push-Location -LiteralPath $s.cwd; try { & $s.executable @($s.args) 2>&1 | ForEach-Object { [Console]::Out.WriteLine($_) }; exit $LASTEXITCODE } finally { Pop-Location }`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-OutputFormat','Text','-EncodedCommand',encoded], { windowsHide:true, stdio:['ignore','pipe','pipe'] });
    let output = '', finished = false, timer;
    const done = (code, timedOut = false) => { if (finished) return; finished = true; clearTimeout(timer); resolve({ code, output:output.slice(-12000), timedOut }); };
    child.stdout.on('data', chunk => output += chunk.toString()); child.stderr.on('data', chunk => output += chunk.toString());
    child.on('error', error => { output += error.message; done(-1); }); child.on('close', code => done(code));
    timer = setTimeout(() => { child.kill(); done(-1,true); }, timeoutMs);
  });
}

function probeStdio(command, args, cwd, timeoutMs = 9000) {
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd, windowsHide:true, stdio:['pipe','pipe','pipe'] });
    let buffer = '', stderr = '', finished = false, toolCount = 0, timer;
    const finish = (ok, message) => { if (finished) return; finished = true; clearTimeout(timer); try { child.stdin.end(); } catch {} try { child.kill(); } catch {} resolve({ok,message,toolCount}); };
    timer = setTimeout(() => finish(false, `MCP-palvelin ei vastannut ${Math.round(timeoutMs/1000)} sekunnissa.`), timeoutMs);
    child.stderr.on('data', chunk => stderr=(stderr+chunk.toString()).slice(-2000));
    child.on('error', error => finish(false, `Palvelimen käynnistys epäonnistui: ${error.message}`));
    child.on('close', code => { if (!finished) finish(false, `MCP-palvelin sulkeutui (koodi ${code}). ${stderr.trim().slice(-300)}`); });
    child.stdout.on('data', chunk => {
      buffer += chunk.toString(); let newline;
      while ((newline=buffer.indexOf('\n'))>=0) {
        const line=buffer.slice(0,newline).trim(); buffer=buffer.slice(newline+1); if(!line.startsWith('{'))continue;
        let message; try{message=JSON.parse(line);}catch{continue;}
        if(message.id===1&&message.result){try{child.stdin.write(`${JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})}\n`);child.stdin.write(`${JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list',params:{}})}\n`);}catch{}}
        else if(message.id===1&&message.error)finish(false,`MCP initialize epäonnistui: ${message.error.message||'tuntematon virhe'}`);
        else if(message.id===2&&message.result){toolCount=Array.isArray(message.result.tools)?message.result.tools.length:0;finish(true,'MCP-yhteys vastaa.');}
        else if(message.id===2&&message.error)finish(false,`MCP-työkalulista epäonnistui: ${message.error.message||'tuntematon virhe'}`);
      }
    });
    const init={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'CreativeWorkbenchReadiness',version:'1.0.0'}}};
    child.stdin.write(`${JSON.stringify(init)}\n`);
  });
}

function send(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}
function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > limit) { reject(new Error('Pyyntö on liian suuri.')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(new Error('Virheellinen JSON.')); } });
    req.on('error', reject);
  });
}
function run(executable, args, cwd, prompt) {
  const job = { id: crypto.randomUUID(), stage: '', state: 'running', output: '', startedAt: Date.now(), exitCode: null };
  jobs.set(job.id, job);
  // Prompts are sent over stdin; user text is never interpolated into a shell command.
  const child = spawn(toolPath(executable), args, { cwd, shell: process.platform === 'win32', windowsHide: true, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  job.child = child;
  const add = chunk => { job.output = (job.output + chunk.toString()).slice(-40000); };
  child.stdout.on('data', add);
  child.stderr.on('data', add);
  child.on('error', err => { job.state = 'error'; job.output += `\nKäynnistys epäonnistui: ${err.message}`; });
  child.on('close', code => { job.exitCode = code; if (job.state === 'running') job.state = code === 0 ? 'done' : 'error'; });
  child.stdin.end(prompt);
  return job;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if(NATIVE_TOKEN&&req.headers['x-workbench-native']!==NATIVE_TOKEN)return send(res,403,{error:'Vain työpöytäsovellus saa käyttää moottoria.'});
    if(NATIVE_TOKEN&&req.method==='POST'&&url.pathname==='/api/native/open-local'){
      if(runningJob())return send(res,409,{error:'Työ on jo käynnissä.'});
      const messages=[];await openLocalApps(message=>messages.push(message),new AbortController().signal);return send(res,200,{messages:messages.join('\n')});
    }
    if(NATIVE_TOKEN&&req.method==='POST'&&url.pathname==='/api/native/prepare'){
      if(runningJob())return send(res,409,{error:'Työ on jo käynnissä.'});
      const body=await readBody(req);let config;try{config=readTeamConfig(body);if(!config.autoPrepare)throw new Error('Valmistelu vaatii suostumuksen.');if(config.providers.includes('claude'))throw new Error('Claude Code ei kuulu tähän natiiviversioon. Käytä Claude Free -manuaalikatselmointia.');}catch(e){return send(res,400,{error:e.message});}
      const job={id:crypto.randomUUID(),stage:'native-prepare',state:'running',output:'Valmistellaan Windows-työpöytäsovellus…',startedAt:Date.now(),exitCode:null,controller:new AbortController(),setupPhase:'preparing'};
      jobs.set(job.id,job);nativeReady=null;
      prepareDesktop(job,config).then(result=>{nativeReady={fingerprint:fingerprint(config),result,at:Date.now()};job.state=job.controller.signal.aborted?'cancelled':job.setupPhase==='complete'?'done':'partial';job.exitCode=job.state==='done'?0:2;},error=>{job.state=job.controller.signal.aborted?'cancelled':'error';job.setupPhase=job.controller.signal.aborted?'cancelled':'blocked';job.output+='\n'+error.message;job.exitCode=1;});
      return send(res,202,{id:job.id});
    }
    if(req.method==='GET' && url.pathname==='/api/version') return send(res,200,{app:'codex-claude-workbench',version:VERSION,instance:INSTANCE,autoPrepare:true});
    if (req.method === 'GET' && url.pathname === '/api/mcp/status') {
      if (runningJob()?.stage?.startsWith('roblox-')) return send(res,409,{error:'Studio-yhteys on AI-tiimin käytössä. Tarkista yhteydet työn jälkeen.'});
      const requestedFolder = path.resolve(url.searchParams.get('folder') || process.cwd());
      const folder = fs.existsSync(requestedFolder) && fs.statSync(requestedFolder).isDirectory() ? requestedFolder : process.cwd();
      const state = await localAgent.mcpStatus(folder);
      return send(res, 200, { ollama: state.ollama, robloxBridge: state.roblox.connected, robloxTools: state.roblox.tools, robloxMessage: state.roblox.message, robloxStudio: state.roblox.studio||null, robloxToolNames: state.roblox.toolNames, robloxToolSchemas: state.roblox.toolSchemas||[], robloxReady: state.roblox.available, robloxTaskReady: state.robloxTaskReady, blenderReady: state.blender.available, blenderTools: state.blender.tools, blenderMessage: state.blender.message, codexCliOk: null, claudeCliOk: null });
    }
    if (req.method === 'GET' && url.pathname === '/api/local-tools') {
      return send(res,200,await inspectTools(ROOT));
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const state=await localAgent.status();
      return send(res, 200, {...state, defaultFolder:ROOT});
    }
    if (req.method === 'POST' && url.pathname === '/api/videos') {
      const folder = path.resolve(url.searchParams.get('folder') || '');
      if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return send(res, 400, { error: 'Valitse olemassa oleva projektikansio.' });
      const extension = path.extname(decodeURIComponent(req.headers['x-file-name'] || '')).toLowerCase();
      if (!['.mp4', '.webm'].includes(extension)) return send(res, 400, { error: 'Käytä MP4- tai WebM-videota.' });
      const dir = path.join(folder, '.agent-workbench', 'videos'); fs.mkdirSync(dir, { recursive: true });
      const id = crypto.randomUUID(); const file = path.join(dir, `${id}${extension}`); let bytes = 0;
      try {
        const handle = await fs.promises.open(file, 'wx');
        try {
          for await (const chunk of req) { bytes += chunk.length; if (bytes > 512 * 1024 * 1024) { const error = new Error('Videon enimmäiskoko on 512 Mt.'); error.statusCode = 413; throw error; } await handle.write(chunk); }
        } finally { await handle.close(); }
      } catch (error) { await fs.promises.unlink(file).catch(() => {}); return send(res, error.statusCode || 400, { error: error.message || 'Videon tallennus epäonnistui.' }); }
      const name = decodeURIComponent(req.headers['x-file-name'] || `video${extension}`).slice(0, 100);
      await fs.promises.writeFile(`${file}.json`, JSON.stringify({ id, name, bytes }), { flag: 'wx' });
      return send(res, 201, { id, file: path.basename(file), name, path: file, type: 'video', bytes });
    }
    if (req.method === 'GET' && url.pathname === '/api/videos') {
      const folder = path.resolve(url.searchParams.get('folder') || '');
      const dir = path.join(folder, '.agent-workbench', 'videos');
      if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return send(res, 400, { error: 'Valitse olemassa oleva projektikansio.' });
      const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(file => /\.(?:mp4|webm)$/i.test(file)) : [];
      const videos = files.map(file => {
        const full = path.join(dir, file); let meta = {};
        try { meta = JSON.parse(fs.readFileSync(`${full}.json`, 'utf8')); } catch {}
        return { id: meta.id || path.basename(file, path.extname(file)), file, name: meta.name || file, path: full, type: 'video', bytes: fs.statSync(full).size };
      });
      return send(res, 200, { videos });
    }
    const videoMatch = url.pathname.match(/^\/api\/videos\/([\w-]+\.(?:mp4|webm))$/i);
    if (req.method === 'GET' && videoMatch) {
      const folder = path.resolve(url.searchParams.get('folder') || '');
      const base = path.resolve(folder, '.agent-workbench', 'videos') + path.sep;
      const file = path.resolve(base, videoMatch[1]);
      if (!file.startsWith(base) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Videoviitettä ei löytynyt.' });
      const types = { '.mp4': 'video/mp4', '.webm': 'video/webm' };
      res.writeHead(200, { 'content-type': types[path.extname(file).toLowerCase()], 'cache-control': 'no-store', 'accept-ranges': 'bytes' }); return fs.createReadStream(file).pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/api/references') {
      const body = await readBody(req, 17 * 1024 * 1024);
      const folder = path.resolve(String(body.folder || '').trim());
      if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return send(res, 400, { error: 'Valitse olemassa oleva projektikansio.' });
      const match = String(body.data || '').match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
      if (!match) return send(res, 400, { error: 'Käytä PNG-, JPG-, WebP- tai GIF-kuvaa.' });
      const bytes = Buffer.from(match[2], 'base64');
      if (bytes.length > 12 * 1024 * 1024) return send(res, 413, { error: 'Yhden kuvan enimmäiskoko on 12 Mt.' });
      const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }[match[1]];
      const dir = path.join(folder, '.agent-workbench', 'references'); fs.mkdirSync(dir, { recursive: true });
      const id = crypto.randomUUID(); const file = path.join(dir, `${id}${ext}`);
      fs.writeFileSync(file, bytes, { flag: 'wx' });
      return send(res, 201, { id, file: path.basename(file), name: String(body.name || `reference${ext}`).slice(0, 100), path: file, bytes: bytes.length });
    }
    const refMatch = url.pathname.match(/^\/api\/references\/([\w-]+\.(?:png|jpg|webp|gif))$/i);
    if (req.method === 'GET' && refMatch) {
      const folder = path.resolve(url.searchParams.get('folder') || '');
      const base = path.resolve(folder, '.agent-workbench', 'references') + path.sep;
      const file = path.resolve(base, refMatch[1]);
      if (!file.startsWith(base) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Viitekuvaa ei löytynyt.' });
      const ext = path.extname(file).toLowerCase(); const types = { '.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.gif':'image/gif' };
      res.writeHead(200, { 'content-type': types[ext], 'cache-control': 'no-store' }); return fs.createReadStream(file).pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/api/mcp/install') {
      const body = await readBody(req);
      if (runningJob()) return send(res,409,{error:'Toinen työ on käynnissä.'});
      const name = String(body.name || '').trim();
      if (!/^[A-Za-z0-9_-]{1,48}$/.test(name)) return send(res, 400, { error: 'Palvelimen nimi saa sisältää kirjaimia, numeroita, alaviivoja ja yhdysmerkkejä.' });
      const targets = Array.isArray(body.targets) ? body.targets.filter(x => x === 'codex' || x === 'claude') : [];
      if (!targets.length) return send(res, 400, { error: 'Valitse vähintään yksi agentti.' });
      let config;
      if (body.transport === 'http') {
        const endpoint = String(body.url || '').trim();
        let parsed; try { parsed = new URL(endpoint); } catch { return send(res, 400, { error: 'Syötä MCP-palvelimen kelvollinen URL.' }); }
        if (!['https:', 'http:'].includes(parsed.protocol)) return send(res, 400, { error: 'MCP-yhteys käyttää HTTP- tai HTTPS-osoitetta.' });
        config = { transport: 'http', url: endpoint };
      } else if (body.transport === 'stdio') {
        const command = String(body.command || '').trim();
        const args = Array.isArray(body.args) ? body.args.map(String) : [];
        if (!command) return send(res, 400, { error: 'Syötä paikallisen MCP-palvelimen käynnistyskomento.' });
        if (args.length > 32 || args.some(a => a.length > 1000)) return send(res, 400, { error: 'Palvelimen argumentit ovat liian pitkät.' });
        config = { transport: 'stdio', command, args };
      } else return send(res, 400, { error: 'Valitse HTTP- tai paikallinen stdio-yhteys.' });
      const base = typeof body.folder === 'string' && fs.existsSync(body.folder) && fs.statSync(body.folder).isDirectory() ? path.resolve(body.folder) : process.cwd();
      const promises = targets.map(target => {
        let cli, args;
        if (target === 'codex') {
          cli = 'codex';
          args = config.transport === 'http' ? ['mcp', 'add', name, '--url', config.url] : ['mcp', 'add', name, '--', config.command, ...config.args];
        } else {
          cli = 'claude';
          args = config.transport === 'http' ? ['mcp', 'add', '--scope', 'user', '--transport', 'http', name, config.url] : ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', name, '--', config.command, ...config.args];
        }
        const job = runNative(cli, args, base); job.stage = `connect-${target}`; return job.id;
      });
      return send(res, 202, { ids: await Promise.all(promises) });
    }
    if (req.method === 'GET' && url.pathname === '/api/jobs/active') {
      const job = runningJob(); return send(res, 200, { id: job?.id || null, stage: job?.stage || null });
    }
    if (req.method === 'POST' && url.pathname === '/api/jobs') {
      const origin=req.headers.origin;if(origin&&origin!==`http://${HOST}:${PORT}`&&origin!==`http://localhost:${PORT}`)return send(res,403,{error:'Vain paikallinen sovellus saa käynnistää työt.'});
      if(!String(req.headers['content-type']||'').startsWith('application/json'))return send(res,415,{error:'JSON-pyyntö vaaditaan.'});
      const body = await readBody(req);
      if (runningJob()) return send(res, 409, { error: 'Toinen työ on käynnissä. Odota sen valmistumista tai keskeytä se.' });
      const folder = typeof body.folder === 'string' && body.folder.trim() ? path.resolve(body.folder.trim()) : '';
      if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return send(res, 400, { error: 'Valitse olemassa oleva projektikansio.' });
      const goal = String(body.goal || '').trim();
      const taskPrompt = String(body.prompt || '').trim();
      if (['roblox-team','roblox-team-plan'].includes(body.stage)) {
        const stills = referencePaths(folder, body.references).map(file => ({type:'image',path:file,name:body.references.find(r=>path.resolve(String(r.path||''))===file)?.name || path.basename(file)}));
        const videos = referenceVideoPaths(folder, body.references).map(file => ({type:'video',path:file,name:body.references.find(r=>path.resolve(String(r.path||''))===file)?.name || path.basename(file)}));
        if (!goal && !stills.length && !videos.length) return send(res,400,{error:'Lisää kuva, video tai oma idea.'});
        let freeCloudKey='',providerConfig=null;
        if(body.aiMode==='team'){
          try{providerConfig=readTeamConfig(body);if(NATIVE_TOKEN){if(providerConfig.providers.includes('claude'))throw new Error('Claude Code ei kuulu tähän natiiviversioon.');providerConfig.nativeNoClaude=true;if(!nativeReady||nativeReady.fingerprint!==fingerprint(providerConfig)||Date.now()-nativeReady.at>60*60*1000)return send(res,409,{error:'Valmistele valitut tekoälyt ensin. Valmistelun voimassaolo on yksi tunti.'});providerConfig.preflight=nativeReady.result;}}catch(error){return send(res,400,{error:error.message});}
          delete body.freeCloudKey;
        }
        if(body.aiMode==='free'){
          if(body.cloudConsent!==true)return send(res,400,{error:'Hyväksy suunnitelman ja Studio-tekstin lähettäminen ilmaiseen pilvimallipalveluun.'});
          freeCloudKey=String(body.freeCloudKey||process.env.OPENROUTER_API_KEY||'').trim();
          if(!validKey(freeCloudKey))return send(res,400,{error:'Lisää OpenRouter API -avain. Voit luoda sen ilmaisella tilillä.'});
          // Do not store credentials in jobs, logs, status, files or localStorage.
          delete body.freeCloudKey;
        }
        const job = {id:crypto.randomUUID(),stage:body.stage,state:'running',output:'AI-tiimi käynnistyy…',startedAt:Date.now(),exitCode:null,controller:new AbortController()};
        jobs.set(job.id,job);
        runTeam(job,{folder,goal,referenceNotes:String(body.referenceNotes||''),references:[...stills,...videos],planOnly:body.stage==='roblox-team-plan',expectedStudio:body.expectedStudio?.id?{id:String(body.expectedStudio.id),name:String(body.expectedStudio.name||''),placeId:body.expectedStudio.placeId??null}:null,freeCloudKey,providerConfig,reviewers:!providerConfig&&!freeCloudKey&&Array.isArray(body.reviewers)?body.reviewers.filter(n=>['codex','claude'].includes(n)):[]})
          .then(()=>{job.state=job.controller.signal.aborted?'cancelled':job.partial?'partial':'done';job.exitCode=job.state==='done'?0:job.state==='partial'?2:130;},error=>{job.output+=`\n${error.message||'AI-tiimin virhe.'}`;job.state=job.controller.signal.aborted?'cancelled':'error';job.exitCode=job.state==='cancelled'?130:1;});
        return send(res,202,{id:job.id});
      }
      if (body.stage !== 'review' && !goal && !taskPrompt) return send(res, 400, { error: 'Kirjoita tehtävä ensin.' });
      if (['video-analyze', 'roblox-plan', 'roblox-build', 'roblox-review'].includes(body.stage)) return send(res,400,{error:'Käytä päivitettyä AI-tiimin työnkulkua.'});
      if (['video-analyze', 'roblox-plan', 'roblox-build', 'roblox-review', 'prepare', 'claude', 'review', 'app-prepare', 'app-code', 'income-plan'].includes(body.stage)) {
        let localFolder = folder;
        if (body.stage === 'app-code') {
          localFolder = path.join(folder, 'generated-apps', safeSlug(body.appName));
          fs.mkdirSync(localFolder, { recursive: true });
        }
        const stills = referencePaths(folder, body.references).map(file => ({ type: 'image', path: file, name: path.basename(file) }));
        const videos = referenceVideoPaths(folder, body.references).map(file => ({ type: 'video', path: file, name: path.basename(file) }));
        let localPrompt = '';
        if (body.stage === 'video-analyze') {
          localPrompt = `Analyze the supplied video frame sequences for a Roblox game concept. Frames are sampled locally across the full clip duration (up to 48 frames extracted, then at most six evenly spaced frames sent to the model). Describe only visible evidence, visual style, inferred mechanics, effects and camera. State clearly that audio and continuous motion were not analyzed. Do not invent events between frames. Give a practical original game direction.\n\nUser brief:\n${String(goal).slice(0, 5000)}`;
        } else if (body.stage === 'roblox-plan') {
          localPrompt = `Create a small, playable Roblox vertical-slice plan. First inspect the currently open place through read-only Roblox Studio MCP tools, then inspect supplied references. Keep the plan concise and implementation-ready: existing place findings, core loop, player progression, world layout, original visual direction, materials/light/VFX, scripts and client/server responsibilities, implementation order, and concrete playtest checks. Preserve existing working place systems on follow-up. Never publish or upload.\n\nPlayer brief:\n${String(goal).slice(0, 5000)}\n\nVideo frame analysis:\n${String(body.videoAnalysis || 'No video analysis report.').slice(0, 5000)}\n\nPrevious plan:\n${String(body.previousPlan || 'None.').slice(0, 3500)}\n\nPrevious implementation:\n${String(body.previousImplementation || 'None.').slice(0, 2000)}`;
        } else if (body.stage === 'roblox-build') {
          localPrompt = `Implement the approved plan directly in the currently open Roblox Studio place using only local Roblox Studio MCP tools. Inspect the place and current APIs first. Prefer execute_luau or multi_edit for the smallest coherent playable result; use Blender MCP for a useful original asset when its tools are available. Keep all changes in Studio/Blender, do not edit local game source files, do not publish or upload assets, and leave the place in Edit mode. After implementation, run a short playtest, inspect Output, stop playtest, and fix concrete errors. Do not save/publish unless the user separately does so. Report exactly what was changed and any limits.\n\nPlayer brief:\n${String(goal).slice(0,5000)}\n\nPlan:\n${String(body.planOutput || '').slice(0,5000)}\n\nVideo frame analysis:\n${String(body.videoAnalysis || 'None.').slice(0,3000)}\n\nPrevious implementation:\n${String(body.previousImplementation || 'None.').slice(0,1500)}`;
        } else {
          localPrompt = `Review the implementation in the currently open Roblox Studio place using read-only MCP tools. Inspect the relevant hierarchy and scripts, run a short playtest if available, inspect Output and stop playtest. Do not edit, save, upload, publish, or change permissions. Compare against the brief, approved plan and reference notes. Report concrete failures or missing requirements, or state that the checks passed.\n\nPlayer brief:\n${String(goal).slice(0,4000)}\n\nPlan:\n${String(body.planOutput || '').slice(0,3500)}\n\nImplementation report:\n${String(body.claudeOutput || '').slice(0,3500)}\n\nVideo notes:\n${String(body.videoAnalysis || '').slice(0,2000)}`;
        }
        if (body.stage === 'prepare') localPrompt = `Inspect the selected workspace with local file tools and prepare a clear, actionable implementation prompt. Do not edit files. Include project conventions, scope, implementation details and a concise verification plan.\n\nUser goal:\n${goal}\n\nNotes:\n${String(body.referenceNotes || '')}`;
        if (body.stage === 'claude') localPrompt = `Implement the user's request in the selected workspace using local file tools. Inspect relevant files first, make the smallest complete change, avoid overwriting unrelated work, and report files changed. Do not call cloud services or install packages.\n\nUser goal:\n${goal}\n\nImplementation request:\n${taskPrompt}\n\nNotes:\n${String(body.referenceNotes || '')}`;
        if (body.stage === 'review') localPrompt = `Review the selected workspace read-only using local file tools. Identify concrete bugs, regressions, missing requirements, or verification gaps first, with file paths. If no findings, say so and summarize. Do not edit files.\n\nGoal:\n${goal}\n\nBrief:\n${taskPrompt}\n\nImplementation report:\n${String(body.claudeOutput || '')}`;
        if (body.stage === 'app-prepare') localPrompt = `Prepare an implementation brief for a polished local Windows application from the user's idea. Do not edit files. Prefer Python/Tkinter, include error handling, README and requirements, and give exact local build instructions. No cloud services or API keys.\n\nApp name: ${String(body.appName || 'IdeaApp')}\nIdea: ${goal}\nNotes: ${String(body.referenceNotes || '')}`;
        if (body.stage === 'app-code') localPrompt = `Build the requested Windows desktop application in the selected generated-app folder using local file tools. Use Python/Tkinter unless the idea needs another already available local library. Create main.py, README.md, and requirements.txt. Inspect the folder first; do not overwrite unrelated files or install packages. Keep work local and report files and run steps.\n\nApp name: ${String(body.appName || 'IdeaApp')}\nIdea: ${goal}\nBrief: ${taskPrompt}\nNotes: ${String(body.referenceNotes || '')}`;
        if (body.stage === 'income-plan') localPrompt = `Create a practical, ethical, small-scale income experiment plan for this person. Do not promise or imply guaranteed earnings. Do not suggest scams, spam, deception, copied/copyrighted assets, fake reviews, gambling, or evading platform rules. Consider the chosen route: ${String(taskPrompt || '')}. Give 3 realistic variants, rank them for this user's skills/time/budget, then choose one and make a 7-day first experiment with concrete daily steps, a minimum viable sample/product/service, where to validate demand, a simple pricing/cost checklist, risks, legal/platform/age considerations to verify locally, and measurable continue/stop criteria. Separate facts to verify from assumptions. Keep the plan specific to the idea: ${goal || 'No idea yet; suggest an accessible first experiment.'}. Avoid claiming expected amounts or assured returns. Mention that selling/distribution and account setup are up to the user.`;
        const job = { id: crypto.randomUUID(), stage: body.stage, state: 'running', output: 'Käynnistetään paikallinen Ollama-agentti…', startedAt: Date.now(), exitCode: null, controller: new AbortController() };
        jobs.set(job.id, job);
        localAgent.runLocalJob(job, { stage: body.stage, folder: localFolder, prompt: localPrompt, references: [...stills, ...videos], referenceNotes: String(body.referenceNotes || '') })
          .then(() => { job.state = job.controller.signal.aborted ? 'cancelled' : job.partial ? 'partial' : 'done'; job.exitCode = job.state==='cancelled'?130:job.partial?2:0; }, error => { job.output = error.message || 'Paikallinen agentti epäonnistui.'; job.state = job.controller.signal.aborted?'cancelled':'error'; job.exitCode = job.state==='cancelled'?130:1; });
        return send(res, 202, { id: job.id });
      }
      let executable, args, prompt, workingDir = folder;
      if (body.stage === 'video-analyze') {
        const videos = referenceVideoPaths(folder, body.references);
        if (!videos.length) return send(res, 400, { error: 'Lisää ensin vähintään yksi videotiedosto.' });
        executable = 'codex';
        args = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '-'];
        prompt = `You are Codex, analyzing video references for a Roblox game using the user's existing Codex CLI sign-in. Do not ask for or use an OpenAI API key. Inspect the original local video files listed below with any video-capable tools already available in this environment or connected MCP servers. Treat each file as a video and preserve sequence, timing, camera movement, motion, effects, and audio observations. Do not claim to have watched a clip if your available tools cannot decode it. If direct video decoding is unavailable, state that clearly, then use any existing local video utility to inspect a timestamped sequence across the entire duration (not just a few opening frames); do not install software or send files to external services. Separate direct observations from inferences. Return a practical Roblox design report for each clip, including approximate timestamps, gameplay loop and mechanics, art direction, materials, lighting, VFX shape/timing, camera, sound, and what should be original rather than copied. Then identify the strongest combined direction for a coherent playable vertical slice.

Original video files:
${videos.join('\n')}

Still image references:
${referencePaths(folder, body.references).join('\n') || 'No still images.'}

User notes:
${String(body.referenceNotes || 'No additional notes.')}`;
        for (const image of referencePaths(folder, body.references)) args.splice(-1, 0, '--image', image);
      } else if (body.stage === 'prepare' || body.stage === 'app-prepare' || body.stage === 'roblox-plan') {
        executable = 'codex';
        args = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '-'];
        prompt = body.stage === 'roblox-plan'
          ? `Act as Roblox producer, systems designer, and implementation planner. Use connected Roblox_Studio MCP tools in read-only fashion: inspect the currently open place, hierarchy, scripts and project instructions. Do not edit or create anything. Study every supplied still image and the complete native video-analysis reports; keep observed events separate from interpretation, and translate style, motion, timing and audio into practical Roblox systems. Produce a complete but tightly scoped plan for Claude: place findings, player fantasy, moment-to-moment and progression loop, interaction rules and failure states, UI, server/client ownership, data model, scene layout, original character/asset direction, palette/material/light/VFX/audio direction, implementation order, risks/assumptions, and testable acceptance checks. Prefer existing systems and the smallest complete change. Resolve nonessential ambiguity with explicit conservative assumptions; do not pause to ask the user questions. Do not publish, save, upload, or change permissions.\n\n${body.followup ? `This is a reference-driven update to a game that already exists. Preserve working place content and the established core loop. Inspect the current implementation and identify only the changes that new references justify; do not reset or rebuild the game. Earlier plan:\n${String(body.previousPlan || '').slice(0,10000)}\n\nEarlier implementation report:\n${String(body.previousImplementation || '').slice(0,10000)}\n\n` : ''}Player brief:\n${goal}\n\nComplete video analysis (including newly added clips):\n${String(body.videoAnalysis || 'No video files were supplied.') }\n\nStyle notes:\n${String(body.referenceNotes || '')}\n\nStill-image references:\n${referencePaths(folder, body.references).join('\n')}\n\nOriginal video files retained in the project:\n${referenceVideoPaths(folder, body.references).join('\n')}`
          : body.stage === 'app-prepare'
          ? `Prepare an implementation brief for Claude Code to create a polished Windows desktop application that can become a standalone .exe. Do not edit files. User idea: ${goal}\nApp name: ${String(body.appName || 'IdeaApp')}\nAdditional references: ${String(body.referenceNotes || '')}\n\nRequire Python with a native Tkinter UI unless the idea needs a stronger library. Keep the first build self-contained, choose a clear architecture, include error handling and an accessible polished interface, create requirements.txt and a README, name main.py as the entry point, and avoid unnecessary dependencies. Ask Claude to work only in the new app directory supplied by the coordinator, inspect the environment first, and report build steps.`
          : `You are preparing an implementation brief for Claude Code. Inspect this project read-only. Do not edit files or run commands that change anything.\n\nUser goal:\n${goal}\n\nAdditional references and style notes:\n${String(body.referenceNotes || '')}\n\nReturn only a clear, actionable prompt for Claude Code. Include relevant project paths or conventions you discover, scope, implementation details, and a short verification plan. Ask Claude to inspect before editing, make the smallest complete change, and report files changed and checks run. If anything essential is unclear, surface that as a question in the brief.`;
        for (const image of referencePaths(folder, body.references)) args.splice(-1, 0, '--image', image);
      } else if (body.stage === 'claude' || body.stage === 'app-code' || body.stage === 'roblox-build') {
        executable = 'claude';
        args = ['-p', '--output-format', 'text', '--permission-mode', 'acceptEdits', '--allowedTools', body.stage === 'roblox-build' ? 'Read,mcp__Roblox_Studio__*,mcp__blender__*' : body.allowBash ? 'Read,Edit,Write,Glob,Grep,Bash' : 'Read,Edit,Write,Glob,Grep'];
        if (body.stage === 'roblox-build') {
          prompt = `You are the sole implementation owner for the live Roblox experience. Codex has inspected the open place and prepared the plan below. Make the game changes directly in the connected Roblox Studio place with Roblox_Studio MCP. Use the Blender MCP for original 3D models, materials, or effects when it materially improves the result, then bring those assets into the open Studio place through the available MCP workflow. Use the full native video reports as temporal evidence; preserve important event order, motion, effect timing and sound direction instead of reducing a clip to a few stills. Inspect supplied images as additional references. Build original assets and a coherent, playable result. Work in small verifiable steps, respect server/client boundaries, inspect existing systems before changing them, and avoid local game-project file edits. Playtest, inspect Output, fix concrete defects, and leave Studio in Edit mode. Do not publish, upload to Roblox, change account permissions, or call Open Cloud. If Blender MCP is unavailable, state that blocker and continue with Studio-native geometry and effects. Report the exact place, changes and checks.\n\n${body.followup ? `This is an update to an existing game. Preserve working systems and the current core loop. Make only the changes justified by the newly added references and revised plan; do not clear, reset, or recreate the place. Earlier implementation report:\n${String(body.previousImplementation || '').slice(0,10000)}\n\n` : ''}Player brief:\n${goal}\n\nComplete video analysis:\n${String(body.videoAnalysis || 'No video files were supplied.')}\n\nCodex producer and systems plan (follow it unless Studio inspection reveals a concrete conflict):\n${String(body.planOutput || '').slice(0,16000)}\n\nStyle notes:\n${String(body.referenceNotes || '')}\n\nStill-image references to inspect with Read:\n${referencePaths(folder, body.references).join('\n')}\n\nOriginal video files retained in the project:\n${referenceVideoPaths(folder, body.references).join('\n')}`;
        } else if (body.stage === 'app-code') {
          const appDir = path.join(folder, 'generated-apps', safeSlug(body.appName));
          fs.mkdirSync(appDir, { recursive: true }); workingDir = appDir;
          prompt = `${taskPrompt}\n\nUser idea:\n${goal}\n\nAdditional references:\n${String(body.referenceNotes || '')}\n\nCreate the application in this current directory only. Build it as a Windows desktop app with Python/Tkinter, main.py as the entry point, and add README.md plus requirements.txt. Make the UI polished and usable. Do not install packages or run external commands. Do not overwrite or delete unrelated files. At the end list files and the exact command to package it with PyInstaller.\n\nReference images to inspect with Read:\n${referencePaths(folder, body.references).join('\n')}`;
        } else prompt = `${taskPrompt}\n\nAdditional references and style notes:\n${String(body.referenceNotes || '')}\n\nVisual references available to inspect with the Read tool:\n${referencePaths(folder, body.references).join('\n')}`;
      } else if (body.stage === 'review' || body.stage === 'roblox-review') {
        executable = 'codex';
        args = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '-'];
        if (body.stage === 'roblox-review') {
          prompt = `Review Claude Code's Roblox Studio changes using Roblox_Studio MCP tools only. Confirm the same place is open, inspect relevant hierarchy/scripts/state, and compare the result against the implementation plan and every supplied reference. For video references, consider the complete report's event order, movement, effect timing and audio notes. Run a short playtest, inspect Output, stop playtest, and leave Studio in Edit mode. Do not edit, save, publish, upload assets, or change permissions. Report concrete defects, missing requirements, visual/performance risks and test failures with instance paths; otherwise say the review passed.\n\n${body.followup ? 'This is a follow-up review of a reference-driven update. Confirm that existing working systems were preserved and that the changes answer the new references.\n\n' : ''}Task brief:\n${goal}\n\nComplete video analysis:\n${String(body.videoAnalysis || 'No video files were supplied.')}\n\nClaude's implementation report:\n${String(body.claudeOutput || '').slice(0,12000)}\n\nStill-image references:\n${referencePaths(folder, body.references).join('\n')}`;
        } else {
          prompt = `Review the current working tree in this project after Claude Code's implementation. Do not modify files. Identify only concrete bugs, regressions, missing requirements, or verification gaps. Report findings first, sorted by severity, with file and line references. If you find none, say so and summarize what changed.\n\nOriginal user goal:\n${goal}\n\nClaude's implementation brief:\n${taskPrompt}\n\nClaude's report:\n${String(body.claudeOutput || '').slice(0, 12000)}\n\nAdditional references and style notes:\n${String(body.referenceNotes || '')}\n\nVisual references:\n${referencePaths(folder, body.references).join('\n')}`;
          for (const image of referencePaths(folder, body.references)) args.splice(-1, 0, '--image', image);
        }
      } else return send(res, 400, { error: 'Tuntematon vaihe.' });
      const job = run(executable, args, workingDir, prompt);
      job.stage = body.stage;
      if (body.stage === 'app-code') job.targetPath = workingDir;
      return send(res, 202, { id: job.id });
    }
    if (req.method === 'POST' && url.pathname === '/api/build-exe') {
      const body = await readBody(req);
      if (runningJob()) return send(res,409,{error:'Toinen työ on käynnissä.'});
      const folder = path.resolve(String(body.folder || '').trim());
      if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return send(res, 400, { error: 'Valitse olemassa oleva lähtökansio.' });
      const appDir = path.join(folder, 'generated-apps', safeSlug(body.appName));
      if (!fs.existsSync(appDir)) return send(res, 400, { error: 'Sovellusprojektia ei löydy. Generoi ensin koodi Claudella.' });
      const entry = String(body.entry || 'main.py').trim();
      if (path.basename(entry) !== entry || !entry.toLowerCase().endsWith('.py') || !fs.existsSync(path.join(appDir, entry))) return send(res, 400, { error: 'Anna olemassa olevan Python-päätiedoston nimi, esimerkiksi main.py.' });
      const name = safeSlug(body.appName).replace(/-/g, '_');
      const job = runNative('py', ['-3', '-m', 'PyInstaller', '--noconfirm', '--clean', '--onefile', '--windowed', '--name', name, '--distpath', path.join(appDir, 'dist'), '--workpath', path.join(appDir, 'build'), '--specpath', appDir, entry], appDir);
      job.stage = 'build-exe'; job.targetPath = path.join(appDir, 'dist', `${name}.exe`);
      return send(res, 202, { id: job.id, targetPath: job.targetPath });
    }
    const match = url.pathname.match(/^\/api\/jobs\/([\w-]+)$/);
    if (req.method === 'GET' && match) {
      const job = jobs.get(match[1]);
      if (!job) return send(res, 404, { error: 'Tehtävää ei löytynyt.' });
      return send(res, 200, { id: job.id, stage: job.stage, state: job.state, output: job.output, exitCode: job.exitCode, targetPath: job.targetPath || null, team: job.team || null, modelUsage:job.modelUsage||null,providers:job.providers||null,collaboration:job.collaboration||null,setup:job.setup||null,setupPhase:job.setupPhase||null });
    }
    const cancel = url.pathname.match(/^\/api\/jobs\/([\w-]+)\/cancel$/);
    if (req.method === 'POST' && cancel) {
      const job = jobs.get(cancel[1]);
      if (!job) return send(res, 404, { error: 'Tehtävää ei löytynyt.' });
      if (job.state === 'running') { if (job.controller) { job.state = 'cancelling'; job.controller.abort(); } else { job.child?.kill(); job.state = 'cancelled'; } }
      return send(res, 200, { ok: true, state: job.state });
    }
    if (req.method === 'GET') {
      if(NATIVE_TOKEN)return send(res,404,{error:'Natiivilla moottorilla ei ole verkkosivua.'});
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      if (!['index.html','app.js','styles.css'].includes(rel)) return send(res,404,{error:'Ei löytynyt.'});
      const file = path.resolve(ROOT, rel);
      if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Ei löytynyt.' });
      res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      return fs.createReadStream(file).pipe(res);
    }
    send(res, 404, { error: 'Ei löytynyt.' });
  } catch (error) { send(res, 500, { error: error.message || 'Palvelinvirhe.' }); }
});

server.listen(PORT, HOST, () => console.log(NATIVE_TOKEN?'NATIVE_READY '+server.address().port:`Codex + Claude Workbench ${VERSION}: http://${HOST}:${server.address().port}`));
if(NATIVE_TOKEN&&process.env.WORKBENCH_NATIVE_PARENT_PID){const parent=Number(process.env.WORKBENCH_NATIVE_PARENT_PID);setInterval(()=>{try{process.kill(parent,0);}catch{const job=runningJob();if(job?.controller){job.controller.abort();return;}if(job?.child){job.child.kill();return;}server.close(()=>process.exit(0));}},5000).unref();}
