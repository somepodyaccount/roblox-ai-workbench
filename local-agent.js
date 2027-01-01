const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { StudioSession } = require('./studio-session');

const OLLAMA_URL = 'http://127.0.0.1:11434';
const MODEL = 'qwen3.5:9b';

async function status() {
  try {
    const response = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!response.ok) return { available: false, model: MODEL, message: `Ollama vastasi ${response.status}` };
    const data = await response.json();
    const models = (data.models || []).map(x => x.name);
    const selected = models.find(x => x === MODEL) || models.find(x => x.startsWith('qwen3.5:')) || '';
    return { available: Boolean(selected), model: selected || MODEL, models, message: selected ? 'paikallinen malli valmis' : `Lataa paikallinen malli: ${MODEL}` };
  } catch {
    return { available: false, model: MODEL, message: 'Käynnistä Ollama tällä koneella.' };
  }
}

async function mcpStatus(cwd, deps = {status,openMcp}) {
  const ollama = await deps.status();
  const result = { ollama, roblox: { available:false, connected:false, tools:0, toolNames:[], message:'Roblox Studio MCP ei vastaa.' }, blender: { available:false, tools:0, toolNames:[], message:'Blender MCP -asetusta ei löydy.' } };
  for (const name of ['Roblox_Studio','blender']) {
    let client;
    const target=result[name==='Roblox_Studio'?'roblox':'blender'];
    try {
      client=deps.openMcp(name,cwd);const tools=await client.initialize();
      target.tools=tools.length;target.toolNames=tools.map(t=>t.name);
      target.connected=true;
      target.toolSchemas=tools.map(t=>({name:t.name,required:t.inputSchema?.required||[]}));
      if(!tools.length)throw new Error('MCP ei tarjoa työkaluja.');
      if(name==='Roblox_Studio'){
        const studio=await new StudioSession(client,tools).initialize();
        target.studio=studio.target;
        target.message='Studio valmis · '+(studio.target?.name||studio.target?.id||'yksi vanhan MCP-version place');
      }else target.message='yhteys vastaa';
      target.available=true;
    } catch(error){ target.message=error.message; }
    finally{client?.close();}
  }
  result.robloxTaskReady=Boolean(ollama.available&&result.roblox.available);
  return result;
}

function readMcpConfig(name) {
  const file = path.join(os.homedir(), '.claude.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers?.[name] || null; } catch { return null; }
}

function launchSpec(name) {
  if (name === 'Roblox_Studio') {
    const batch = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Roblox', 'mcp.bat');
    return batch && fs.existsSync(batch) ? { command: 'cmd.exe', args: ['/d', '/c', batch] } : null;
  }
  const config = readMcpConfig(name);
  if (!config || (config.transport || config.type) !== 'stdio' || !config.command || !Array.isArray(config.args)) return null;
  const expand = value => String(value).replace(/%LOCALAPPDATA%/gi, process.env.LOCALAPPDATA || '').replace(/%APPDATA%/gi, process.env.APPDATA || '');
  return { command: expand(config.command), args: config.args.map(expand), env: config.env || {} };
}

function openMcp(name, cwd, testSpec) {
  const spec = testSpec || launchSpec(name);
  if (!spec) throw new Error(`${name} MCP -käynnistystä ei löydy paikallisista asetuksista.`);
  const child = spawn(spec.command, spec.args, { cwd, windowsHide: true, env: { ...process.env, ...(spec.env || {}) }, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
  const pending = new Map();
  let buffer = '', stderr = '', nextId = 0, closed = false;
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-3000); });
  child.stdout.on('data', chunk => {
    buffer += chunk.toString(); let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
      if (!line.startsWith('{')) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id === undefined || !pending.has(msg.id)) continue;
      const item = pending.get(msg.id); pending.delete(msg.id); clearTimeout(item.timer);
      msg.error ? item.reject(new Error(msg.error.message || 'MCP-työkalu epäonnistui.')) : item.resolve(msg.result);
    }
  });
  child.on('error', error => { closed = true; for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); });
  child.on('close', code => { closed = true; for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error(`MCP sulkeutui (${code}). ${stderr.slice(-500)}`)); } pending.clear(); });
  const request = (method, params, timeoutMs = 180000) => new Promise((resolve, reject) => {
    if (closed) return reject(new Error(`${name} MCP ei ole käynnissä.`));
    const id = ++nextId, timer = setTimeout(() => { pending.delete(id); reject(new Error(`${name} MCP -pyyntö aikakatkaistiin.`)); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); } catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
  });
  const notify = method => { if (!closed) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`); };
  return {
    async initialize() {
      await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'LocalGameWorkbench', version: '1.0.0' } }, 12000);
      notify('notifications/initialized');
      const all=[],seen=new Set();let cursor;do{if(cursor&&seen.has(cursor))throw new Error('MCP-työkalulistan sivutus toistui.');if(cursor)seen.add(cursor);const page=await request('tools/list',cursor?{cursor}:{},12000);all.push(...(page.tools||[]));cursor=page.nextCursor;}while(cursor&&all.length<500&&seen.size<30);return all;
    },
    call: (tool, args) => request('tools/call', { name: tool, arguments: args }),
    close() { closed=true;for(const item of pending.values()){clearTimeout(item.timer);item.reject(new Error('MCP suljettiin.'));}pending.clear();try { child.stdin.end();child.kill(); } catch {} }
  };
}

const READ_TOOLS = new Set(['get_studio_state','get_best_practices','list_roblox_skills','get_roblox_skill','inspect_instance','search_game_tree','script_grep','script_read','script_search','get_console_output','list_plugin_actions','list_plugin_guis','screen_capture']);
const PLAN_TOOL_LIMITS = new Map([['get_studio_state',1],['search_game_tree',2],['inspect_instance',2],['script_grep',1],['script_read',2],['get_best_practices',1]]);
const BUILD_TOOLS = new Set([...READ_TOOLS, 'execute_luau','multi_edit','start_stop_play','save_place']);
const BUILD_TOOL_LIMITS = new Set(['get_studio_state','search_game_tree','inspect_instance','script_grep','script_read','execute_luau','multi_edit','start_stop_play','save_place']);
function allowed(stage, server, name) {
  if (server === 'blender') return /^(get|list|inspect|create|generate|run|execute|model|render|import|export|set)/i.test(name) && !/delete|remove|publish|upload/i.test(name);
  if (stage === 'roblox-plan' || stage === 'video-analyze') return READ_TOOLS.has(name);
  if (stage === 'roblox-review') return READ_TOOLS.has(name) || ['start_stop_play'].includes(name);
  return BUILD_TOOLS.has(name);
}

function compactSchema(schema, depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 3) return { type: 'object', properties: {} };
  const out = {};
  if (typeof schema.type === 'string') out.type = schema.type;
  if (typeof schema.description === 'string') out.description = schema.description.slice(0, 120);
  if (Array.isArray(schema.required)) out.required = schema.required.slice(0, 12);
  if (Array.isArray(schema.enum)) out.enum = schema.enum.slice(0, 12);
  if (schema.items) out.items = compactSchema(schema.items, depth + 1);
  if (schema.properties && typeof schema.properties === 'object') {
    out.properties = Object.fromEntries(Object.entries(schema.properties).slice(0, 14).map(([key, value]) => [key, compactSchema(value, depth + 1)]));
  }
  return out.type ? out : { type: 'object', properties: out.properties || {} };
}

function safeWorkspacePath(root, requested) {
  const resolved = path.resolve(root, String(requested || '.'));
  const base = path.resolve(root) + path.sep;
  if (resolved !== path.resolve(root) && !resolved.startsWith(base)) throw new Error('Tiedostopolku pitää pitää valitun työkansion sisällä.');
  return resolved;
}

async function videoFrames(file, dest, index) {
  const py = spawnSync('py', ['-3', '-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  const exe = (py.stdout || '').trim().split(/\r?\n/).pop();
  if (py.status !== 0 || !exe || !fs.existsSync(exe)) throw new Error('Paikallista videonpurkajaa ei löytynyt (imageio-ffmpeg).');
  const probe = spawnSync(exe, ['-i', file], { encoding: 'utf8', windowsHide: true, timeout: 12000, maxBuffer: 1024 * 1024 });
  const durationText = `${probe.stderr || ''}\n${probe.stdout || ''}`.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
  const seconds = durationText ? Number(durationText[1]) * 3600 + Number(durationText[2]) * 60 + Number(durationText[3]) : 240;
  const interval = Math.max(1, Math.ceil(seconds / 48));
  fs.mkdirSync(dest, { recursive: true });
  const out = path.join(dest, `clip-${index}-%03d.jpg`);
  await new Promise((resolve, reject) => {
    const child = spawn(exe, ['-v','error','-i',file,'-vf',`fps=1/${interval},scale=512:-1`,'-frames:v','48','-q:v','7',out], { windowsHide: true, stdio: ['ignore','ignore','pipe'] });
    let err = ''; child.stderr.on('data', d => err += d.toString());
    child.on('error', reject); child.on('close', code => code === 0 ? resolve() : reject(new Error(err.slice(-1200) || `ffmpeg päättyi (${code})`)));
  });
  return fs.readdirSync(dest).filter(x => x.startsWith(`clip-${index}-`) && x.endsWith('.jpg')).sort().map(x => path.join(dest,x));
}

async function ollamaChat(messages, tools = [], model = MODEL, signal) {
  const response = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(600000)]) : (signal || AbortSignal.timeout(600000)),
    body: JSON.stringify({ model, messages, tools: tools.length ? tools : undefined, stream: false, keep_alive: '10m', options: { temperature: 0.2, num_ctx: Math.max(4096, Math.min(32768, Number(process.env.WORKBENCH_CONTEXT) || 12288)) } })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Ollama vastasi ${response.status}.`);
  return data.message || { role: 'assistant', content: '' };
}

async function runLocalJob(job, { stage, folder, prompt, references = [], referenceNotes = '' }) {
  const state = await status();
  if (!state.available) throw new Error(state.message);
  job.output = `Paikallinen ${state.model} käsittelee tehtävää. Pilvipalvelua ei kutsuta.\n`;
  const clients = new Map();
  const toolDefs = [];
  const localTools = new Map();
  let tempFrameDir = '';
  if (['prepare','claude','review','app-prepare','app-code'].includes(stage)) {
    const fileTools = [
      { name: 'workspace_list', description: 'List files in the selected workspace. Use a relative directory path.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
      { name: 'workspace_read', description: 'Read a UTF-8 text file inside the selected workspace.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }
    ];
    if (['claude','app-code'].includes(stage)) fileTools.push({ name: 'workspace_write', description: 'Create or replace a UTF-8 text file inside the selected workspace. Never write outside the selected workspace.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path','content'] } });
    for (const t of fileTools) { const exposed = `Local__${t.name}`; toolDefs.push({ type: 'function', function: { name: exposed, description: t.description, parameters: t.parameters } }); localTools.set(exposed, { local: true, name: t.name }); }
  }
  const wantsRoblox = stage.startsWith('roblox-');
  const servers = wantsRoblox ? ['Roblox_Studio', ...(stage === 'roblox-build' ? ['blender'] : [])] : [];
  try {
    for (const server of servers) {
      try {
        const client = openMcp(server, folder); clients.set(server, client);
        const tools = await client.initialize();
        let serverToolCount = 0;
        for (const t of tools) {
          if (!allowed(stage, server, t.name)) continue;
          if (stage === 'roblox-build' && server === 'Roblox_Studio' && !BUILD_TOOL_LIMITS.has(t.name)) continue;
          if (stage === 'roblox-build' && server === 'blender' && (serverToolCount >= 6 || !/scene|object|model|mesh|script|python|render|asset|create|execute/i.test(t.name))) continue;
          if (server === 'Roblox_Studio' && stage === 'roblox-plan' && !PLAN_TOOL_LIMITS.has(t.name)) continue;
          const exposed = `${server}__${t.name}`;
          const definition = { type: 'function', function: { name: exposed, description: String(t.description || t.name).slice(0, 450), parameters: compactSchema(t.inputSchema) } };
          if (stage === 'roblox-plan' && JSON.stringify([...toolDefs, definition]).length > 6200 && !['get_studio_state','search_game_tree','inspect_instance'].includes(t.name)) continue;
          toolDefs.push(definition);
          localTools.set(exposed, { client, name: t.name, server });
          serverToolCount++;
        }
      } catch (error) { job.output += `${server}: ${error.message}\n`; }
    }
    let images = [];
    if (stage === 'video-analyze') {
      const videos = references.filter(r => r.type === 'video' && r.path && fs.existsSync(r.path));
      tempFrameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollama-video-frames-'));
      let index = 0;
      for (const video of videos) {
        index++;
        const frames = await videoFrames(video.path, tempFrameDir, index);
        const sampled = frames.length <= 6 ? frames : Array.from({ length: 6 }, (_, i) => frames[Math.round(i * (frames.length - 1) / 5)]);
        images.push(...sampled.map(p => fs.readFileSync(p).toString('base64')));
        prompt += `\n\nVideo ${index}: ${video.name}. Enintään kuusi paikallisesti purettua, aikajärjestyksessä olevaa ruutua on valittu tasaisesti koko näytejaksosta. Älä kutsu tätä täydelliseksi liikkeen tai äänen analyysiksi; kuvaile vain ruuduista havaittava ajallinen kehitys ja nimeä rajoitteet.`;
      }
      if (!images.length) throw new Error('Videosta ei saatu paikallisia ruutuja analysoitavaksi.');
    } else {
      const stills = references.filter(r => r.type !== 'video' && r.path && fs.existsSync(r.path)).slice(0,4);
      images = stills.map(r => fs.readFileSync(r.path).toString('base64'));
    }
    const systemPrompt = `You are a local assistant. Never claim to be Claude or Codex. Use only local Ollama and provided tools. Do not publish/upload to Roblox. Video images are timestamp-ordered frames; do not claim audio or full-motion analysis.${stage === 'roblox-build' ? ' For Studio implementation, inspect only the necessary objects, then batch related changes into as few execute_luau or multi_edit calls as possible. Avoid repeated whole-tree searches and repeated playtests. Build the smallest coherent playable loop before polish. Make one brief playtest and fix only concrete errors. When implementation is complete, stop calling tools and report exactly what changed.' : ''}`;
    let messages = [{ role: 'system', content: systemPrompt }, { role: 'user', content: `${prompt}\n\nUser reference notes:\n${String(referenceNotes || '').slice(0, 2500)}`, ...(images.length ? { images } : {}) }];
    const maxToolTurns = stage === 'roblox-build' ? 32 : stage === 'roblox-plan' ? 16 : 20;
    for (let turn = 0; turn < maxToolTurns; turn++) {
      if (job.controller?.signal.aborted) throw new Error('Keskeytetty.');
      const answer = await ollamaChat(messages, toolDefs, state.model, job.controller?.signal);
      if (turn === 0 && messages[1]?.images) messages[1] = { ...messages[1], content: `${messages[1].content}\n\nKuvaviitteet käsiteltiin ensimmäisellä kierroksella. Käytä niistä jo tehtyjä havaintoja; kuvia ei lähetetä uudestaan seuraavilla kierroksilla.` };
      messages.push(answer);
      const calls = answer.tool_calls || [];
      if (!calls.length) { job.output = String(answer.content || 'Paikallinen malli ei palauttanut tekstiä.'); return; }
      for (const call of calls) {
        if (job.controller?.signal.aborted) throw new Error('Keskeytetty.');
        const name = call.function?.name, target = localTools.get(name);
        if (!target) { messages.push({ role: 'tool', name, content: 'Tool not available.' }); continue; }
        let args = call.function?.arguments ?? {};
        if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
        if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
        job.output = target.local ? `Paikallinen malli käyttää työkansion työkalua ${target.name}…` : `Paikallinen malli käyttää MCP-työkalua ${target.server}.${target.name}…`;
        let result;
        try {
          if (target.local) {
            const file = safeWorkspacePath(folder, args.path);
            if (target.name === 'workspace_list') result = { content: [{ type: 'text', text: fs.existsSync(file) && fs.statSync(file).isDirectory() ? fs.readdirSync(file, { withFileTypes: true }).map(x => `${x.isDirectory() ? '[dir] ' : ''}${x.name}`).join('\n') : 'Directory not found.' }] };
            else if (target.name === 'workspace_read') result = { content: [{ type: 'text', text: fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8').slice(0, 24000) : 'File not found.' }] };
            else if (target.name === 'workspace_write') { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, String(args.content || ''), 'utf8'); result = { content: [{ type: 'text', text: `Wrote ${path.relative(folder,file)}` }] }; }
          } else result = await target.client.call(target.name, args);
        }
        catch (error) { result = { isError: true, content: [{ type: 'text', text: error.message }] }; }
        const content = (result.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n').slice(0, 4500);
        messages.push({ role: 'tool', name, content: result.isError ? `Tool error: ${content}` : content });
      }
      if (messages.length > 10) messages = [messages[0], messages[1], ...messages.slice(-8)];
    }
    const finalRequest = [...messages, { role: 'user', content: 'Lopeta työkalujen käyttö nyt. Tee lyhyt loppuraportti tähänastisista toimista ja kerro selvästi, jäikö toteutus kesken. Älä kutsu enää työkaluja.' }];
    try {
      const final = await ollamaChat(finalRequest, [], state.model, job.controller?.signal);
      job.output = String(final.content || 'Työkalukierrosten raja tuli vastaan. Osa työstä voi olla tehty; tarkista Roblox Studio ja käynnistä rajatumpi tehtävä jäljellä oleville muutoksille.');
      job.partial = true;
      return;
    } catch {
      job.output = 'Agentti käytti enimmäismäärän työkalukierroksia. Roblox Studiossa voi olla osittaisia muutoksia; tarkista paikka ennen uutta yritystä ja pyydä seuraavaksi yksi rajattu muutos kerrallaan.';
      job.partial = true;
      return;
    }
  } catch (error) {
    if (/context length|context size|maximum context|num_ctx/i.test(String(error.message))) throw new Error('Tämä tehtävä ylitti paikallisen mallin kontekstirajan. Pienennä viitteiden määrää tai jaa pyyntö kahteen osaan; Roblox- ja videotehtävissä sovellus rajaa nyt kuvia ja työkalutuloksia automaattisesti.');
    throw error;
  } finally {
    for (const client of clients.values()) client.close();
    if (tempFrameDir) { try { fs.rmSync(tempFrameDir, { recursive: true, force: true }); } catch {} }
  }
}

module.exports = { status, mcpStatus, runLocalJob, openMcp, ollamaChat };
