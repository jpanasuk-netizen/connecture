import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { localChat, models, recall, webSources } from './oracle.js';
import { missionWorker } from './mission-worker.js';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it('retrieves Oracle lines with corrections ahead of equally relevant claims', () => {
  const root = mkdtempSync(join(tmpdir(), 'oracle-'));
  try {
    const brain = join(root, '00-Shared/BRAIN');
    mkdirSync(brain, { recursive: true });
    writeFileSync(join(brain, 'BRAIN.md'), '# Brain\nThe router is offline');
    writeFileSync(join(brain, 'CORRECTIONS.md'), 'The router is online');
    writeFileSync(join(root, 'other.md'), 'The router is private');
    expect(recall('router', root).map((s) => s.title)).toEqual([
      '00-Shared/BRAIN/CORRECTIONS.md:1',
      '00-Shared/BRAIN/BRAIN.md:2',
    ]);
    expect(recall('unrelated', root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('filters cloud entries and rechecks aliases before sending content', async () => {
  const f = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ models: [{ name: 'x:cloud' }, { name: 'y', remote_host: 'host' }, { name: 'ok' }] }),
    )
    .mockResolvedValueOnce(Response.json({ models: [{ name: 'ok' }] }))
    .mockResolvedValueOnce(Response.json({ model_info: {}, remote_model: 'hosted' }));
  vi.stubGlobal('fetch', f);
  expect(await models()).toEqual(['ok']);
  await expect(localChat('ok', 'private notes')).rejects.toThrow(/alias/);
  expect(JSON.stringify(f.mock.calls)).not.toContain('private notes');
});
it('routes a mission to loopback with token accounting and no provider key', async () => {
  const f = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ models: [{ name: 'ok' }] }))
    .mockResolvedValueOnce(Response.json({ model_info: {} }))
    .mockResolvedValueOnce(
      Response.json({ message: { content: 'report' }, eval_count: 9, prompt_eval_count: 4 }),
    );
  vi.stubGlobal('fetch', f);
  expect(await missionWorker('local:ok', 'draft', false)).toEqual({ text: 'report', tokens: 13, cost: 0 });
  expect(f.mock.calls.every(([u]) => u.startsWith('http://127.0.0.1:11434/api/'))).toBe(true);
  expect(f.mock.calls[2][1].headers.Authorization).toBeUndefined();
});
it('sends only the explicit search phrase, never follows result links and ignores unsafe links', async () => {
  vi.stubEnv('OLLAMA_API_KEY', 'fixture');
  const f = vi.fn().mockResolvedValue(
    Response.json({
      results: [
        { title: 'ok', url: 'https://example.com/', content: 'source' },
        { url: 'javascript:alert(1)', content: 'unsafe' },
      ],
    }),
  );
  vi.stubGlobal('fetch', f);
  expect(await webSources('public phrase')).toEqual([
    { title: 'ok', url: 'https://example.com/', excerpt: 'source' },
  ]);
  expect(f).toHaveBeenCalledTimes(1);
  expect(f.mock.calls[0][0]).toBe('https://ollama.com/api/web_search');
  expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ query: 'public phrase', max_results: 4 });
});
it('does not issue a web request when unconfigured', async () => {
  vi.stubEnv('OLLAMA_API_KEY', '');
  const f = vi.fn();
  vi.stubGlobal('fetch', f);
  await expect(webSources('query')).rejects.toThrow(/OLLAMA_API_KEY/);
  expect(f).not.toHaveBeenCalled();
});

it('prefers a known loaded model without inventing a loyal model tag', async () => {
  vi.stubEnv('CONNECTURE_WINDOWS_OLLAMA', '0');
  vi.stubEnv('CONNECTURE_PREFERRED_MODEL', 'second:latest');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
    models: [{name:'first:latest'}, {name:'second:latest'}],
  })));
  expect(await models()).toEqual(['second:latest','first:latest']);
});

it('restricts Windows transport to loopback and passes prompts on stdin', async () => {
  const { windowsArgs } = await import('./ollama-transport.js');
  expect(windowsArgs('chat')).toContain('@-');
  expect(windowsArgs('chat').at(-1)).toBe('http://127.0.0.1:11434/api/chat');
  expect(windowsArgs('tags')).not.toContain('@-');
  expect(windowsArgs('ps')).not.toContain('-L');
});

it('discovers Loyal independently and ignores the LightBringer embedding models', async () => {
  vi.stubEnv('CONNECTURE_LOYAL','1');
  vi.stubEnv('CONNECTURE_WINDOWS_OLLAMA','0');
  const f = vi.fn(async (url:string) => {
    if (url.endsWith('/health')) return Response.json({status:'ok'});
    if (url.endsWith('/tags')) return Response.json({models:[
      {name:'nomic-embed-text:latest'}, {name:'bge-m3:latest'}, {name:'glm-5.2:cloud'}
    ]});
    expect(url).toBe('http://127.0.0.1:8095/v1/chat/completions');
    return Response.json({choices:[{message:{content:'READY'}}],usage:{total_tokens:12}});
  });
  vi.stubGlobal('fetch', f);
  const [loyal,...others] = await models();
  expect(loyal).toContain('8095');
  expect(others).toEqual([]);
  expect(await localChat(loyal,'test')).toEqual({text:'READY',tokens:12,cost:0});
  expect(f).toHaveBeenCalledTimes(4);
});
it('does not substitute another model when Loyal goes offline', async () => {
  vi.stubEnv('CONNECTURE_LOYAL','1');
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(Error('offline')));
  const {LOYAL}=await import('./oracle.js');
  await expect(localChat(LOYAL,'test')).rejects.toThrow(/8095/);
});

it('requests a final answer from Loyal and ignores separate and inline reasoning', async () => {
  vi.stubEnv('CONNECTURE_LOYAL', '1');
  vi.stubEnv('CONNECTURE_WINDOWS_OLLAMA', '0');
  const { LOYAL } = await import('./oracle.js');
  const f = vi.fn()
    .mockResolvedValueOnce(Response.json({ status: 'ok' }))
    .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'stop',
      message: { reasoning_content: 'private', content: '<think>hidden</think>RTX 4070 [4]' } }] }));
  vi.stubGlobal('fetch', f);
  expect((await localChat(LOYAL, 'hardware?')).text).toBe('RTX 4070 [4]');
  expect(JSON.parse(f.mock.calls[1][1].body)).toMatchObject({
    model: 'loyal', max_tokens: 2048, chat_template_kwargs: { enable_thinking: false },
  });
});

it.each([['length', ''], ['stop', '<think>unfinished'], ['length', 'partial answer']])(
  'rejects incomplete Loyal output with finish reason %s', async (finish_reason, content) => {
    vi.stubEnv('CONNECTURE_LOYAL', '1');
    vi.stubEnv('CONNECTURE_WINDOWS_OLLAMA', '0');
    const { LOYAL, NoLoyalAnswer } = await import('./oracle.js');
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ status: 'ok' }))
      .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason,
        message: { reasoning_content: 'private', content } }] })));
    await expect(localChat(LOYAL, 'hardware?')).rejects.toBeInstanceOf(NoLoyalAnswer);
  },
);

it('keeps fleet ownership tables, approval lists and dated lab caveats together', () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-'));
  try {
    const dir = join(root, '00-Shared/BRAIN');
    mkdirSync(dir, {recursive:true});
    writeFileSync(join(dir,'BRAIN.md'),'FLEET.md covers responsibilities');
    writeFileSync(join(dir,'FLEET.md'),'| Seat | Inbox | Owns | Never |\n|---|---|---|---|\n| Leo | leo | Dispatch | Billing |\n\n## End');
    writeFileSync(join(dir,'CANON.md'),'## 3. Gates\n1. Send and spend\n2. Publish\n## 5. Lab\nRTX 4070\nSTALE 2026-08-25');
    expect(recall('Who owns which responsibilities in our AI agent fleet?',root)[0].excerpt).toContain('Dispatch');
    const gates = recall('What are the standing human approval gates?',root)[0];
    expect(gates.excerpt).toContain('Publish');
    expect(gates.excerpt).not.toContain('4070');
    expect(recall('RTX 4070 local lab',root)[0].excerpt).toContain('STALE 2026-08-25');
  } finally {rmSync(root,{recursive:true,force:true});}
});
it('records the raw Loyal total separately from measured prompt and completion counts', async () => {
  vi.stubEnv('CONNECTURE_LOYAL','1');
  vi.stubEnv('CONNECTURE_WINDOWS_OLLAMA','0');
  const {LOYAL} = await import('./oracle.js');
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({status:'ok'}))
    .mockResolvedValueOnce(Response.json({choices:[{finish_reason:'stop',message:{content:'answer'}}],
      usage:{prompt_tokens:488,completion_tokens:265,total_tokens:787}})));
  expect(await localChat(LOYAL,'test')).toMatchObject({tokens:753,usage:{
    promptTokens:488,completionTokens:265,reportedTotal:787,finishReason:'stop'}});
});

it('sends only encoded search terms to Windows SearXNG without a hosted credential', async () => {
  vi.stubEnv('CONNECTURE_SEARXNG','1');
  vi.stubEnv('CONNECTURE_WINDOWS_OLLAMA','0');
  vi.stubEnv('OLLAMA_API_KEY','must-not-leak');
  const f = vi.fn().mockResolvedValueOnce(Response.json({instance_name:'Connecture Search'}))
    .mockResolvedValueOnce(Response.json({results:[{title:'Hit',content:'Evidence',url:'https://example.org/'}]}));
  vi.stubGlobal('fetch',f);
  expect(await webSources('A & B')).toEqual([{title:'Hit',excerpt:'Evidence',url:'https://example.org/'}]);
  expect(f.mock.calls[1][0]).toBe('http://127.0.0.1:18081/search');
  expect(f.mock.calls[1][1].body).toBe('q=A+%26+B&format=json');
  expect(JSON.stringify(f.mock.calls)).not.toContain('must-not-leak');
  const {windowsArgs}=await import('./ollama-transport.js');
  expect(windowsArgs('search')).toContain('@-');
  expect(windowsArgs('search').at(-1)).toBe('http://127.0.0.1:18081/search');
});
it('does not send a query or fall back to cloud if the wrong service owns the port',async()=>{
  vi.stubEnv('CONNECTURE_SEARXNG','1');
  vi.stubEnv('CONNECTURE_WINDOWS_OLLAMA','0');
  const f=vi.fn().mockResolvedValue(Response.json({instance_name:'other'}));
  vi.stubGlobal('fetch',f);
  await expect(webSources('private')).rejects.toThrow(/18081/);
  expect(f).toHaveBeenCalledTimes(1);
});
