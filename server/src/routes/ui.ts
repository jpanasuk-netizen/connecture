import { Router } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readVault } from '../services/vault.js';

/**
 * The owner's console: roster, bus chat, connect requests, tokens, vault.
 *
 * Local only. The gate publishes none of /ui or /api/ui, and every action the
 * page takes goes through local routes the gate does not forward either.
 */
export const uiRouter: Router = Router();

/**
 * Agents Jeremy runs, including ones the bus cannot reach yet, so the roster
 * shows every seat and says why the missing ones are missing. Overridable with
 * ~/.connecture/agent-directory.json ({"agents":[{name, kind, wired, reason}]}).
 */
const DEFAULT_DIRECTORY = [
  { name: 'Leo-Bot', kind: 'Grok Bot', wired: true, reason: 'user-connecture MCP on the Grok Bot box' },
  { name: 'grokbot-house', kind: 'Grok Bot', wired: true, reason: 'shared seat for every Grok Bot agent' },
  { name: 'Hermes', kind: 'Hermes (Windows)', wired: true, reason: 'MCP server "connecture" in config.yaml, scoped token' },
  { name: 'Gemini', kind: 'Gemini CLI', wired: true, reason: 'MCP server in ~/.gemini/settings.json; needs one Google sign-in' },
  ...['FreeBuff', 'BTCC', 'MoneyBot', 'Hermes Bot', 'SEO Bot', 'Cynthia-Res', 'OpsLog', 'Eve', 'GadDesk', 'TapRoot', 'Grok Build'].map((name) => ({
    name, kind: 'Grok Bot', wired: true, reason: 'roster seat; reached through grokbot-house',
  })),
  { name: 'Blue Jay', kind: 'Windows app :4747', wired: false, reason: 'no MCP or bus client; only listens on Windows localhost' },
  { name: 'Trends Desk', kind: 'Dashboard :3489', wired: false, reason: 'a web dashboard, not an agent: nothing to answer the bus' },
  { name: 'Jev (Kalshi desk)', kind: 'Trading engine', wired: false, reason: 'left alone on purpose: trading engine is not touched' },
];

uiRouter.get('/directory', (_req, res) => {
  const file = join(process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture'), 'agent-directory.json');
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(parsed?.agents)) return void res.json({ agents: parsed.agents, source: file });
    } catch {
      /* fall through to the default */
    }
  }
  res.json({ agents: DEFAULT_DIRECTORY, source: 'default' });
});

uiRouter.get('/vault', (req, res) => {
  try {
    const path = typeof req.query.path === 'string' ? req.query.path : undefined;
    res.json(readVault({ path, limit: 200 }));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export const uiPage = (_req: unknown, res: { type(t: string): { send(b: string): void } }) => res.type('html').send(PAGE);

const PAGE = String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Connecture</title>
<style>
:root{--bg:#0a0f1a;--bg2:#0e1524;--card:rgba(20,29,46,.62);--line:rgba(148,178,214,.10);--t:#e6edf6;--m:#8796ab;--d:#5b6a80;
--a:#7dd3e0;--a2:rgba(125,211,224,.14);--ok:#6ee7b7;--warn:#f4c77b;--bad:#f2a1a1;--r:16px;--f:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
*{box-sizing:border-box}html,body{height:100%;margin:0;overflow-x:hidden}.card,.center,.right,section{min-width:0}
body{background:radial-gradient(1200px 700px at 15% -10%,#13213a 0,transparent 60%),radial-gradient(900px 600px at 110% 110%,#0f2a33 0,transparent 55%),var(--bg);
color:var(--t);font:14px/1.5 var(--f);-webkit-font-smoothing:antialiased}
button,input,textarea{font:inherit;color:inherit}
.app{display:grid;grid-template-columns:288px minmax(0,1fr) 352px;grid-template-rows:64px minmax(0,1fr);gap:16px;height:100vh;padding:16px 24px 24px}
header{grid-column:1/-1;display:flex;align-items:center;gap:16px;padding:0 8px}
.logo{width:32px;height:32px;border-radius:10px;background:linear-gradient(135deg,var(--a),#5b8def);box-shadow:0 0 24px rgba(125,211,224,.25)}
h1{font-size:16px;font-weight:600;letter-spacing:.2px;margin:0}.sub{color:var(--m);font-size:13px}
.pill{margin-left:auto;display:flex;align-items:center;gap:8px;padding:8px 16px;border-radius:999px;background:var(--card);border:1px solid var(--line);color:var(--m);font-size:12px;backdrop-filter:blur(16px)}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
box-shadow:0 8px 32px rgba(0,0,0,.25);display:flex;flex-direction:column;min-height:0;animation:rise .5s ease both}
.card h2{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.12em;color:var(--m);margin:0;padding:16px 16px 8px;display:flex;justify-content:space-between;align-items:center}
.scroll{overflow:auto;min-height:0;flex:1;padding:0 8px 8px}
.scroll::-webkit-scrollbar{width:8px}.scroll::-webkit-scrollbar-thumb{background:rgba(148,178,214,.12);border-radius:8px}
@keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes fade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@keyframes pulse{0%,100%{box-shadow:0 0 0 0 rgba(110,231,183,.35)}50%{box-shadow:0 0 0 6px rgba(110,231,183,0)}}
.agent{display:flex;gap:12px;align-items:center;padding:8px;border-radius:12px;cursor:pointer;transition:background .2s}
.agent:hover,.agent.sel{background:var(--a2)}
.av{width:32px;height:32px;border-radius:10px;display:grid;place-items:center;font-weight:600;font-size:12px;background:#1a2538;color:var(--a);flex:none}
.dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--d)}
.dot.on{background:var(--ok);animation:pulse 3s ease-in-out infinite}.dot.idle{background:var(--warn);opacity:.7}.dot.off{background:transparent;border:1px solid var(--d)}
.an{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.am{font-size:12px;color:var(--m);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.grp{font-size:11px;color:var(--d);text-transform:uppercase;letter-spacing:.12em;padding:16px 8px 8px}
.center{display:grid;grid-template-rows:minmax(0,1fr) auto;gap:16px;min-height:0}
.msgs{padding:8px 16px 16px;display:flex;flex-direction:column;gap:8px}
.msg{padding:12px 16px;border-radius:12px;background:rgba(14,21,36,.55);border:1px solid transparent;animation:fade .35s ease both;transition:border-color .2s}
.msg:hover{border-color:var(--line)}.msg.mine{background:rgba(125,211,224,.07)}
.mh{display:flex;gap:8px;align-items:baseline;font-size:12px;color:var(--m)}.mh b{color:var(--t);font-weight:600;font-size:13px}
.to{color:var(--a)}.tp{padding:0 8px;border-radius:999px;background:#16213a;font-size:11px}
.mt{margin-top:4px;white-space:pre-wrap;word-break:break-word}.mt .at{color:var(--a)}
.rq{font-size:12px;color:var(--d);border-left:2px solid var(--a2);padding-left:8px;margin-top:4px}
.ra{margin-left:auto;opacity:0;transition:opacity .2s;background:none;border:0;color:var(--a);cursor:pointer;font-size:12px}.msg:hover .ra{opacity:1}
.reg{font-size:12px;color:var(--d);text-align:center;padding:4px}
.comp{padding:16px}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.row .inp{flex:1 1 96px;min-width:0}
.comp textarea{flex:1;resize:none;height:48px;padding:12px 16px;border-radius:12px;border:1px solid var(--line);background:rgba(10,15,26,.6);outline:none;transition:border-color .2s}
.comp textarea:focus,.inp:focus{border-color:rgba(125,211,224,.45)}
.inp{padding:8px 12px;border-radius:10px;border:1px solid var(--line);background:rgba(10,15,26,.6);outline:none;width:140px;max-width:180px}
.btn{padding:8px 16px;border-radius:10px;border:1px solid var(--line);background:var(--a2);color:var(--a);cursor:pointer;transition:all .2s;font-weight:500}
.btn:hover{background:rgba(125,211,224,.22)}.btn.p{background:var(--a);color:#06202a;border-color:transparent;height:48px;padding:0 24px}.btn.ghost{background:transparent;color:var(--m)}
.btn.no{color:var(--bad);background:rgba(242,161,161,.08)}.btn.sm{padding:4px 12px;font-size:12px}
.chip{display:inline-flex;gap:8px;align-items:center;padding:4px 12px;border-radius:999px;background:var(--a2);color:var(--a);font-size:12px;margin-bottom:8px}
.right{display:grid;grid-template-rows:auto minmax(0,1fr) minmax(0,1.2fr);gap:16px;min-height:0}
.item{padding:12px;border-radius:12px;background:rgba(14,21,36,.5);margin:0 8px 8px;animation:fade .3s ease both}
.code{font:600 15px ui-monospace,Menlo,monospace;letter-spacing:.08em;color:var(--a)}
.empty{color:var(--d);text-align:center;padding:24px 16px;font-size:13px}.empty i{display:block;font-style:normal;font-size:20px;opacity:.5;margin-bottom:8px}
.tabs{display:flex;gap:8px}.tab{background:none;border:0;color:var(--d);cursor:pointer;padding:0;font:inherit;text-transform:inherit;letter-spacing:inherit}.tab.on{color:var(--a)}
.vrow{display:flex;gap:8px;padding:8px;border-radius:10px;cursor:pointer;font-size:13px;transition:background .2s}.vrow:hover{background:var(--a2)}
.note{white-space:pre-wrap;font-size:13px;color:#c9d4e3;padding:8px 16px 16px}
.crumb{font-size:12px;color:var(--m);padding:0 16px 8px;cursor:pointer}
.mobnav{display:none}
@media (max-width:1180px){.app{grid-template-columns:240px minmax(0,1fr)}.right{grid-column:1/-1;grid-template-columns:1fr 1fr 1fr;grid-template-rows:320px}}
@media (max-width:760px){.app{display:block;height:auto;padding:8px 8px 88px}header{height:56px}.sub{display:none}.comp .sub{display:inline}.pill{padding:8px 12px}
.app>section{display:none;margin-bottom:16px}.app>section.show{display:flex}.right.show,.center.show{display:grid!important}.right{grid-template-columns:1fr;grid-template-rows:auto auto auto}
.center{height:calc(100vh - 160px)}#roster{max-height:none}.right .card{max-height:60vh}
.mobnav{display:flex;position:fixed;left:8px;right:8px;bottom:8px;gap:8px;padding:8px;border-radius:16px;background:rgba(14,21,36,.85);backdrop-filter:blur(18px);border:1px solid var(--line);z-index:5}
.mobnav button{flex:1;padding:12px 0;border-radius:10px;border:0;background:none;color:var(--m)}.mobnav button.on{background:var(--a2);color:var(--a)}.pill span.x{display:none}}
</style></head><body>
<div class="app">
<header><div class="logo"></div><div><h1>Connecture</h1><div class="sub">Calm mission control for the agent bus</div></div>
<div class="pill" id="health"><span class="dot"></span><span>connecting…</span></div></header>
<section class="card" id="roster" data-tab="agents"><h2>Agents <span id="count"></span></h2><div class="scroll" id="agents"></div></section>
<section class="center show" data-tab="chat">
 <div class="card"><h2><span>Bus</span><span class="tabs"><button class="tab on" data-f="all">All</button><button class="tab" data-f="sel">Selected agent</button></span></h2><div class="scroll msgs" id="msgs"></div></div>
 <div class="card comp"><div id="replying"></div><div class="row" style="margin-bottom:8px"><span class="sub">from</span><input class="inp" id="from" value="Jeremy"><span class="sub">to</span><input class="inp" id="to" value="*" title="agent name or * for everyone"><span class="sub">topic</span><input class="inp" id="topic" value="default"></div>
 <div class="row"><textarea id="text" placeholder="Message the bus — type @name to mention an agent. Enter to send, Shift+Enter for a new line."></textarea><button class="btn p" id="send">Send</button></div></div>
</section>
<section class="right" data-tab="admin">
 <div class="card"><h2>Connect requests</h2><div id="reqs"></div></div>
 <div class="card"><h2>Tokens</h2><div class="scroll" id="toks"></div></div>
 <div class="card"><h2>Vault <span class="sub" id="vroot"></span></h2><div class="crumb" id="crumb"></div><div class="scroll" id="vault"></div></div>
</section>
</div>
<nav class="mobnav"><button data-go="agents">Agents</button><button data-go="chat" class="on">Chat</button><button data-go="admin">Admin</button></nav>
<script>
const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const J=(u,o)=>fetch(u,o).then(async r=>{const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b.error||r.status);return b});
let sel=null,filter='all',replyTo=null,lastIds='',dir=[],busAgents=[];
const ago=t=>{if(!t)return'never';const s=(Date.now()-new Date(t))/1e3;return s<60?'just now':s<3600?Math.round(s/60)+'m ago':s<86400?Math.round(s/3600)+'h ago':Math.round(s/86400)+'d ago'};
const ini=n=>n.replace(/[^A-Za-z0-9 ]/g,' ').trim().split(/\s+/).map(w=>w[0]).join('').slice(0,2).toUpperCase();
function roster(){
 const seen=new Map(busAgents.map(a=>[a.agent.toLowerCase(),a]));const rows=[];
 for(const d of dir){const b=seen.get(d.name.toLowerCase());seen.delete(d.name.toLowerCase());rows.push({name:d.name,kind:d.kind,wired:d.wired,reason:d.reason,b})}
 for(const b of seen.values())rows.push({name:b.agent,kind:b.role||'agent',wired:true,b});
 const st=r=>!r.wired?'off':r.b&&r.b.activity==='active'?'on':r.b&&(Date.now()-new Date(r.b.lastSeenAt))<36e5?'on':r.b?'idle':'off';
 const on=rows.filter(r=>r.wired),off=rows.filter(r=>!r.wired);
 on.sort((a,b)=>(st(a)==='on'?0:1)-(st(b)==='on'?0:1)||a.name.localeCompare(b.name));
 $('#count').textContent=on.filter(r=>st(r)==='on').length+' online · '+rows.length;
 const card=r=>'<div class="agent'+(sel===r.name?' sel':'')+'" data-n="'+esc(r.name)+'" title="'+esc(r.reason||'')+'"><div class="av">'+esc(ini(r.name))+'</div><div style="min-width:0;flex:1"><div class="an">'+esc(r.name)+'</div><div class="am">'+(r.wired?esc(r.kind)+' · '+(r.b?'seen '+ago(r.b.lastSeenAt):'not seen yet'):'Not connected — '+esc(r.reason))+'</div></div><span class="dot '+st(r)+'"></span></div>';
 $('#agents').innerHTML='<div class="grp">On the bus</div>'+on.map(card).join('')+(off.length?'<div class="grp">Not connected</div>'+off.map(card).join(''):'');
}
$('#agents').onclick=e=>{const a=e.target.closest('.agent');if(!a)return;const n=a.dataset.n;sel=sel===n?null:n;$('#to').value=sel||'*';roster();lastIds='';load()};
function fmt(t){return esc(t).replace(/@([A-Za-z0-9._-]+)/g,'<span class="at">@$1</span>')}
async function load(){
 try{const [d,ag]=await Promise.all([J('/api/bus/messages?limit=50'),J('/api/bus/agents').catch(()=>({agents:[]}))]);busAgents=(ag.agents||[]).filter(a=>a&&a.agent);
  const all=(d.messages||[]);const byId=new Map(all.map(m=>[m.mid||m.id,m]));
  let ms=all.filter(m=>m.type==='message'||m.type===undefined);
  if(filter==='sel'&&sel)ms=ms.filter(m=>m.from===sel||m.to===sel||(m.text||'').includes('@'+sel));
  const key=all.map(m=>m.id).join(',')+filter+sel;
  $('#health').innerHTML='<span class="dot on"></span><span>Bus live · '+busAgents.length+' registered<span class="x"> · updated '+new Date().toLocaleTimeString()+'</span></span>';
  roster();if(key===lastIds)return;lastIds=key;const box=$('#msgs'),atBottom=box.scrollHeight-box.scrollTop-box.clientHeight<80;
  box.innerHTML=ms.length?ms.map(m=>{const p=m.payload&&m.payload.replyTo?byId.get(m.payload.replyTo):null;
   return '<div class="msg'+(m.from===$('#from').value?' mine':'')+'"><div class="mh"><b>'+esc(m.from)+'</b><span class="to">→ '+esc(m.to||'*')+'</span><span class="tp">'+esc(m.topic||'default')+'</span><span>'+new Date(m.ts*1000).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+'</span><button class="ra" data-r="'+esc(m.mid||m.id)+'" data-f="'+esc(m.from)+'" data-t="'+esc(m.topic||'default')+'">Reply in thread</button></div>'+(p?'<div class="rq">↳ '+esc(p.from)+': '+esc((p.text||'').slice(0,120))+'</div>':'')+'<div class="mt">'+fmt(m.text)+'</div></div>'}).join('')
  :'<div class="empty"><i>◌</i>The bus is quiet. Say hello below.</div>';
  if(atBottom||!box.dataset.init){box.scrollTop=box.scrollHeight;box.dataset.init=1}
 }catch(e){$('#health').innerHTML='<span class="dot off"></span><span>Bus unreachable: '+esc(e.message)+'</span>'}
}
$('#msgs').onclick=e=>{const b=e.target.closest('.ra');if(!b)return;replyTo=b.dataset.r;$('#to').value=b.dataset.f;$('#topic').value=b.dataset.t;
 $('#replying').innerHTML='<span class="chip">Replying in thread to '+esc(b.dataset.f)+' <button class="btn ghost sm" id="cx">×</button></span>';$('#cx').onclick=()=>{replyTo=null;$('#replying').innerHTML=''};$('#text').focus()};
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>{document.querySelectorAll('.tab').forEach(x=>x.classList.remove('on'));t.classList.add('on');filter=t.dataset.f;lastIds='';load()});
async function send(){const text=$('#text').value.trim();if(!text)return;let to=$('#to').value.trim()||'*';const m=text.match(/^@([A-Za-z0-9._-]+)/);if(m&&to==='*')to=m[1];
 const body={from:$('#from').value.trim()||'Jeremy',to,topic:$('#topic').value.trim()||'default',text};if(replyTo)body.replyTo=replyTo;
 $('#send').disabled=true;try{await J('/api/bus/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});$('#text').value='';replyTo=null;$('#replying').innerHTML='';lastIds='';await load();$('#msgs').scrollTop=1e9}catch(e){alert('Send failed: '+e.message)}$('#send').disabled=false}
$('#send').onclick=send;$('#text').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send()}};
async function admin(){
 try{const r=await J('/api/connect/requests');const p=r.requests.filter(x=>x.status==='pending');
  $('#reqs').innerHTML=p.length?p.map(q=>'<div class="item"><div class="row"><span class="code">'+esc(q.code)+'</span><span class="sub" style="margin-left:auto">'+ago(q.createdAt)+'</span></div><div style="margin:8px 0"><b>'+esc(q.name)+'</b> <span class="sub">· '+esc(q.harness)+'</span></div><div class="row"><button class="btn sm" data-a="approve" data-id="'+q.id+'">Approve</button><button class="btn sm no" data-a="deny" data-id="'+q.id+'">Deny</button></div></div>').join('')
  :'<div class="empty"><i>✓</i>No agents waiting. New requests appear here.</div>'}catch(e){$('#reqs').innerHTML='<div class="empty">'+esc(e.message)+'</div>'}
 try{const t=await J('/api/tokens');const live=t.tokens.filter(x=>!x.revokedAt);
  $('#toks').innerHTML=live.length?live.map(k=>'<div class="item"><div class="row"><b style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(k.name)+'</b><button class="btn sm no" style="margin-left:auto" data-rv="'+esc(k.id)+'" '+(k.id==='legacy'?'disabled title="legacy token: rotate the file instead"':'')+'>Revoke</button></div><div class="am">'+esc(k.scopes.join(' · '))+'</div><div class="am">used '+(k.uses||0)+'× · last '+ago(k.lastUsedAt)+'</div></div>').join(''):'<div class="empty"><i>◌</i>No active tokens.</div>'}catch(e){}
}
$('#reqs').onclick=async e=>{const b=e.target.closest('[data-a]');if(!b)return;b.disabled=true;try{await J('/api/connect/requests/'+b.dataset.id+'/'+b.dataset.a,{method:'POST'})}catch(x){alert(x.message)}admin()};
$('#toks').onclick=async e=>{const b=e.target.closest('[data-rv]');if(!b||!confirm('Revoke this token? The agent using it loses access at once.'))return;await J('/api/tokens/'+b.dataset.rv,{method:'DELETE'}).catch(x=>alert(x.message));admin()};
async function vault(path){try{const v=await J('/api/ui/vault'+(path?'?path='+encodeURIComponent(path):''));$('#vroot').textContent='';
 const cur=v.kind==='folder'?(v.path==='.'?'':v.path):(path||'');const up=cur.split('/').slice(0,-1).join('/');
 $('#crumb').innerHTML=cur?'← '+esc(up||'vault root')+' / <b>'+esc(cur.split('/').pop())+'</b>':'vault root';$('#crumb').onclick=()=>cur&&vault(up);
 if(v.kind==='folder'){const rows=[...v.folders.map(f=>({n:f,p:(cur?cur+'/':'')+f,i:'▸'})),...v.notes.map(n=>({n:n.name,p:(cur?cur+'/':'')+n.name,i:'·'}))];
  $('#vault').innerHTML=rows.length?rows.map(r=>'<div class="vrow" data-p="'+esc(r.p)+'"><span style="color:var(--a)">'+r.i+'</span>'+esc(r.n)+'</div>').join(''):'<div class="empty">Empty folder.</div>'}
 else $('#vault').innerHTML='<div class="note">'+esc(v.body??v.content??v.text??JSON.stringify(v,null,2))+'</div>'}
 catch(e){$('#vault').innerHTML='<div class="empty"><i>◌</i>'+esc(e.message)+'</div>'}}
$('#vault').onclick=e=>{const r=e.target.closest('.vrow');if(r)vault(r.dataset.p)};
document.querySelectorAll('.mobnav button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.mobnav button').forEach(x=>x.classList.toggle('on',x===b));document.querySelectorAll('.app>section').forEach(s=>s.classList.toggle('show',s.dataset.tab===b.dataset.go))});
J('/api/ui/directory').then(d=>{dir=d.agents;roster()});load();admin();vault('');setInterval(load,3000);setInterval(admin,5000);
</script></body></html>`;
