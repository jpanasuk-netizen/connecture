import { useEffect, useRef, useState } from 'react';
import { CopyButton } from './CopyButton';
import type { View } from './MissionControl';
import './direct-chat.css';

type Pair = {
  question: string;
  answer: string;
  trace?: string[];
  partial?: boolean;
  model: string;
  sources: { title: string; url?: string; excerpt: string }[];
};
type Chat = { id: string; turns: Pair[] };
const key = 'connecture.direct.v1.';
function readChats(): Chat[] {
  try {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(key))
      .flatMap((k) => {
        try {
          const chat = JSON.parse(localStorage.getItem(k)!);
          return key + chat.id === k && Array.isArray(chat.turns) && chat.turns.length ? [chat] : [];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}
export function recent(turns: Pair[]) {
  let budget = 12000;
  const history = [];
  for (const pair of turns.slice(-8).reverse()) {
    // Keep a long survey's question available for “ask them again”.
    const answer = pair.model?.includes('Connecture · bot reports') ? pair.answer.slice(0, 500) : pair.answer;
    budget -= pair.question.length + answer.length;
    if (budget < 0) break;
    history.unshift({ role: 'user', content: pair.question }, { role: 'assistant', content: answer });
  }
  return history;
}
function Reply({ text }: { text: string }) {
  return (
    <>
      {text.split('```').map((part, i) =>
        i % 2 ? (
          <pre key={i}>
            <code>{part.replace(/^[\w.+-]*\n/, '')}</code>
          </pre>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}
export function DirectChat({
  view,
  held,
  refresh,
}: {
  view: Pick<View, 'local' | 'oracle'> & Partial<Pick<View, 'agents' | 'online' | 'unlimited'>>;
  held: string;
  refresh: () => Promise<void>;
}) {
  const [chats, setChats] = useState(readChats);
  const [id, select] = useState(chats[0]?.id || '');
  const current = chats.find((c) => c.id === id);
  const turns = current?.turns ?? [];
  const [pending, wait] = useState('');
  const [model, choose] = useState(() => {
    try {
      return localStorage.getItem('connecture.chatMode') || 'auto';
    } catch {
      return 'local';
    }
  });
  const [trace, update] = useState<string[]>([]);
  const [seconds, tick] = useState(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!pending) return;
    const start = Date.now();
    const interval = setInterval(() => tick(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(interval);
  }, [pending]);
  const selected = model;
  const available = ['auto', 'local'].includes(model) || view.local.includes(selected);
  const [draft, write] = useState(''),
    [error, fail] = useState(''),
    [oracle, toggle] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null),
    log = useRef<HTMLDivElement>(null),
    lock = useRef(false);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [id, turns.length, pending]);
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (!lock.current && (!e.key || e.key.startsWith(key))) setChats(readChats());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  function switchChat(next: string) {
    if (draft.trim() && !confirm('Discard the unsent message?')) return;
    write('');
    fail('');
    select(next);
    toggle(false);

    box.current?.focus();
  }
  async function send() {
    const question = draft.trim();
    if (!question || held || lock.current || !available) return;
    lock.current = true;
    const request = new AbortController();
    controller.current = request;
    tick(0);
    update(['Starting…']);
    const steps: string[] = [];
    wait(question);
    write('');
    fail('');
    try {
      const response = await fetch('/api/missions', {
        method: 'POST',
        signal: request.signal,
        headers: { 'X-Connecture-Control': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'chat',
          mode: model === 'auto' ? 'auto' : 'local',
          model: ['auto', 'local'].includes(model) ? undefined : model,
          question,
          oracle,
          web: model === 'auto',
          history: recent(turns),
        }),
      });
      if (!response.ok || !response.body) throw Error('Connecture is unavailable. Check the local server.');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      let data: (Omit<Pair, 'question'> & { contributors: string[]; partial?: boolean }) | undefined;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop()!;
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line);
          if (event.error) throw Error(event.error);
          if (event.status) {
            steps.push(event.status);
            update([...steps]);
          }
          if (event.result) data = event.result;
        }
      }
      if (!data?.answer)
        throw Error('The connection closed before a reply arrived. Your message is ready to retry.');
      const authors = [...data.contributors, data.model].join(' + ');
      const chat = {
        id: current?.id || crypto.randomUUID(),
        at: Date.now(),
        turns: [
          ...turns,
          {
            question,
            answer: data.answer,
            model: authors,
            partial: data.partial,
            trace: steps,
            sources: data.sources ?? [],
          },
        ],
      };
      setChats([chat, ...chats.filter((c) => c.id !== chat.id)]);
      select(chat.id);
      try {
        localStorage.setItem(key + chat.id, JSON.stringify(chat));
      } catch {
        fail(
          'The reply is visible here, but browser storage is full or unavailable. Copy it before leaving.',
        );
      }
    } catch (e) {
      write(question);
      fail(
        request.signal.aborted
          ? 'Stopped. An already sent request may finish.'
          : e instanceof Error
            ? e.message
            : 'Unable to reach the local model. Try again.',
      );
    } finally {
      controller.current = null;
      lock.current = false;
      wait('');
      void refresh();
      requestAnimationFrame(() => box.current?.focus());
    }
  }
  const reason =
    held ||
    (!available
      ? selected
        ? 'This model is offline. Choose another local model or restart it.'
        : 'Start Loyal in OfflineAI-Hub on port 8095. This list refreshes automatically.'
      : '');
  return (
    <section className="dc" aria-label="Ask Connecture">
      {!turns.length && !pending && <h3>What can I help you with?</h3>}
      {!pending && (
        <div className="dc-mode dc-team">
          {!draft.trim() && (
            <button
              type="button"
              onClick={() => {
                write('Ask the connected bots what they did over the last 10 days');
                box.current?.focus();
              }}
            >
              Team work report
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              write((old) => (old.startsWith('Ask the team: ') ? old : 'Ask the team: ' + old));
              box.current?.focus();
            }}
          >
            Start a discussion
          </button>
          {view.agents?.some((a) => a.registered) && (
            <select
              aria-label="Address a bot"
              value=""
              onChange={(e) => {
                const id = e.target.value;
                if (id) write((old) => '@' + id + ' ' + old.replace(/^Ask the team: /, ''));
                box.current?.focus();
              }}
            >
              <option value="">@ Choose a bot</option>
              {view.agents
                .filter((a) => a.registered)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.success && Date.now() - a.success < 300000 ? ' · replied recently' : ''}
                  </option>
                ))}
            </select>
          )}
          {view.agents && (
            <small>
              {view.online
                ? view.agents.filter((a) => a.registered).length +
                  ' registered · ' +
                  view.agents.filter((a) => a.registered && a.success && Date.now() - a.success < 300000)
                    .length +
                  ' recently replied'
                : 'Bus offline'}
              {view.unlimited ? ' · Unlimited' : ''}
            </small>
          )}
        </div>
      )}
      <header>
        <select
          aria-label="Chat model"
          value={selected}
          disabled={!!pending}
          onChange={(e) => {
            choose(e.target.value);
            try {
              localStorage.setItem('connecture.chatMode', e.target.value);
            } catch {
              fail('This choice will only apply until you leave.');
            }
          }}
        >
          <option value="auto">Auto · Team</option>
          <option value="local">Local only</option>
          {!available && <option value={selected}>{selected || 'No local model online'}</option>}
          {view.local.map((m) => (
            <option value={m} key={m}>
              {m}
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            checked={oracle}
            disabled={!!pending || (!view.oracle && !oracle)}
            onChange={(e) => toggle(e.target.checked)}
          />{' '}
          Use Brain (local only)
        </label>
        <span className="dc-spacer" />
        {!!chats.length && (
          <select
            aria-label="Chat history"
            disabled={!!pending}
            value={id}
            onChange={(e) => switchChat(e.target.value)}
          >
            <option value="">New chat</option>
            {chats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.turns[0].question.slice(0, 54)}
              </option>
            ))}
          </select>
        )}
        <button disabled={!!pending} onClick={() => switchChat('')}>
          + New chat
        </button>
        {current && (
          <button
            disabled={!!pending}
            onClick={() => {
              if (!confirm('Delete this conversation and any unsent draft from this browser?')) return;
              try {
                localStorage.removeItem(key + id);
              } catch {
                fail('Could not delete the saved chat.');
                return;
              }
              setChats(chats.filter((c) => c.id !== id));
              select('');
              write('');
              toggle(false);
              fail('');
            }}
          >
            Delete chat
          </button>
        )}
      </header>
      {(turns.length > 0 || pending) && (
        <div role="log" aria-label="Conversation" ref={log} className="dc-log">
          {turns.map((p, i) => (
            <div key={i}>
              <p className="dc-user">{p.question}</p>
              <strong>{p.model}</strong>
              {p.partial && <p>Specialist reply · Local review unavailable</p>}
              {p.trace && (
                <details>
                  <summary>How this was handled</summary>
                  {p.trace.map((t, i) => (
                    <p key={i}>{t}</p>
                  ))}
                </details>
              )}
              <div className="dc-answer">
                <Reply text={p.answer} />
              </div>
              {p.sources.length > 0 && (
                <details>
                  <summary>Sources · {p.sources.length}</summary>
                  {p.sources.map((s, j) => (
                    <p key={j}>
                      [{j + 1}]{' '}
                      {s.url ? (
                        <a href={s.url} target="_blank" rel="noreferrer">
                          {s.title}
                        </a>
                      ) : (
                        s.title
                      )}{' '}
                      — {s.excerpt}
                    </p>
                  ))}
                </details>
              )}
              <CopyButton text={p.answer} label="Copy reply" />
            </div>
          ))}
          {pending && (
            <>
              <p className="dc-user">{pending}</p>
            </>
          )}
        </div>
      )}
      {pending && (
        <div className="dc-live">
          <span role="status">{trace.at(-1)}</span>
          <time>{seconds}s</time>
          <button onClick={() => controller.current?.abort()}>Stop</button>
        </div>
      )}
      {error && trace.length > 1 && (
        <details>
          <summary>What happened</summary>
          {trace.map((t, i) => (
            <p key={i}>{t}</p>
          ))}
        </details>
      )}
      {error && <p role="alert">{error}</p>}
      {reason && <p role="status">{reason}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={box}
          rows={3}
          aria-label="Message"
          placeholder="What would you like me to do?"
          value={draft}
          maxLength={6000}
          readOnly={!!pending}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button className="dc-go" disabled={!!reason || !!pending || !draft.trim()}>
          {pending ? 'Waiting…' : 'Go'}
        </button>
      </form>
      <small>
        {model === 'auto' && !oracle
          ? 'Use @name or ask two bots to work together. Auto can share messages and use paid calls.'
          : 'Local models only.'}{' '}
        Saved in this browser. Enter to send.
      </small>
    </section>
  );
}
