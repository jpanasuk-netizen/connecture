import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import type {
  SystemAction,
  SystemPartId,
  SystemRunState,
  SystemView,
} from '../types';
import { BusRoster } from './BusRoster';
import { CopyButton } from './CopyButton';

/**
 * The status board: is each part of the stack up, and what does that part even
 * do.
 *
 * This exists because every part of this setup fails the same silent way. Nothing
 * supervises the bus or the gate, and when one dies the only symptom is that a
 * helper quietly stops being able to see anything — which looks exactly like an
 * empty roster, a wrong key, or a misconfigured file. Finding out which of those
 * it was took a person reading process tables and probing ports by hand.
 *
 * So the page is built around two rules:
 *
 * 1. **Every status is read from the machine, never written as prose.** The
 *    sentence under each title is the probe's own output, so the page cannot
 *    claim something is fine when it is not.
 * 2. **Every card explains itself in ordinary words, and says what breaks when
 *    it is off.** A card is meant to be readable by someone who has never heard
 *    the word "bus" — the jargon lives in the glossary at the bottom, and each
 *    card is written as if that glossary were not needed.
 */

/** How often the board re-reads itself, so it goes green without a reload. */
const POLL_MS = 5_000;

/** The card's badge, which is a state plus the word for it. */
type DisplayState = SystemRunState | 'off';

const STATE_STYLE: Record<DisplayState, string> = {
  up: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30',
  down: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  unknown: 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30',
  off: 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30',
};

const STATE_WORD: Record<DisplayState, string> = {
  up: 'Working',
  down: 'Not working',
  unknown: 'Not sure',
  off: 'Off',
};

const STATE_DOT: Record<DisplayState, string> = {
  up: 'bg-emerald-400',
  down: 'bg-amber-400',
  unknown: 'bg-zinc-500',
  off: 'bg-zinc-600',
};

function Badge({ state, word }: { state: DisplayState; word?: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${STATE_STYLE[state]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${STATE_DOT[state]}`} aria-hidden="true" />
      {word ?? STATE_WORD[state]}
    </span>
  );
}

function Mono({ children }: { children: ReactNode }) {
  return (
    <code className="break-all rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
      {children}
    </code>
  );
}

/**
 * One part of the stack, explained.
 *
 * `what` is deliberately one short sentence with no jargon — it is the line that
 * has to land for someone who does not know what any of this is. `why` is the
 * longer version, folded away, so a reader who already understands is not made
 * to scroll past it.
 */
function Part({
  simple,
  what,
  state,
  word,
  detail,
  facts,
  actions,
  blockedBy,
  children,
  why,
}: {
  simple: string;
  what: string;
  state: DisplayState;
  word?: string;
  detail: string;
  facts?: { label: string; value: ReactNode }[];
  actions?: ReactNode;
  blockedBy?: string | null;
  /** Extra rows, for a card with a sub-list of its own. */
  children?: ReactNode;
  why: ReactNode;
}) {
  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4"
      aria-label={simple}
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="font-medium text-zinc-100">{simple}</h3>
        <Badge state={state} word={word} />
      </header>

      <p className="text-sm leading-relaxed text-zinc-300">{what}</p>
      <p className="text-xs leading-relaxed text-zinc-500">{detail}</p>

      {facts && facts.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
          {facts.map((f) => (
            <div key={f.label} className="col-span-2 flex flex-wrap items-baseline gap-2">
              <dt className="text-zinc-600">{f.label}</dt>
              <dd className="text-zinc-400">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {children}

      {blockedBy && (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] leading-relaxed text-amber-200">
          {blockedBy}
        </p>
      )}

      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}

      <details className="text-xs">
        <summary className="cursor-pointer select-none text-zinc-500 hover:text-zinc-300">
          What does this do?
        </summary>
        <div className="mt-2 space-y-2 leading-relaxed text-zinc-400">{why}</div>
      </details>
    </section>
  );
}

function Button({
  children,
  onClick,
  disabled,
  title,
  busy,
  primary,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  busy?: boolean;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      title={title}
      className={
        primary
          ? 'rounded-md bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50'
          : 'rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40'
      }
    >
      {children}
    </button>
  );
}

/**
 * Announce a helper on the bus.
 *
 * Registering is the one bus write that is not destructive and not already on the
 * Bus tab, and it is how a name gets onto the roster in the first place — so the
 * board that reports the roster is the natural place to add to it.
 */
function RegisterHelper({ onRegistered }: { onRegistered: () => void }) {
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const submit = async () => {
    const trimmed = name.trim();
    if (trimmed === '') {
      setError('give the helper a name first — the roster shows this name to everyone.');
      return;
    }
    setBusy(true);
    setDone(null);
    try {
      const result = await api.busRegister({
        name: trimmed,
        ...(model.trim() === '' ? {} : { model: model.trim() }),
      });
      setDone(`“${result.agent}” is on the bus now.`);
      setName('');
      setModel('');
      setError(null);
      onRegistered();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
      <p className="text-xs text-zinc-300">Add a helper to the bus</p>
      <p className="text-[11px] leading-relaxed text-zinc-500">
        This just puts a name on the list. It does not start anything or connect anything — the
        helper itself has to be running and pointed at this bus for its name to mean anything, and
        until then it will show up as quiet.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="name, e.g. hermes-leo"
          aria-label="helper name"
          className="w-48 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
        />
        <input
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder="what it runs on (optional)"
          aria-label="helper model"
          className="w-48 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 placeholder:text-zinc-600"
        />
        <Button onClick={() => void submit()} busy={busy} primary>
          {busy ? 'Adding…' : 'Add'}
        </Button>
      </div>
      {error && <p className="text-[11px] text-amber-300">{error}</p>}
      {done && <p className="text-[11px] text-emerald-300">{done}</p>}
    </div>
  );
}

/** The tour: the whole stack as one picture, for someone seeing it first. */
function Overview() {
  return (
    <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
      <h3 className="font-medium">How the pieces fit together</h3>
      <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-400">{`You
 └── a helper          Muse, Hermes — the AI that does the work
      │
      └── Connecture    the toolbox (this app) — it holds the plugs
            ├── The Bus        notes your helpers leave for each other
            ├── Connectors     your email, your files, your other tools
            └── The Gate       the locked door
                  └── The Front Door   an address helpers on the
                                        internet can knock on`}</pre>
      <p className="text-xs leading-relaxed text-zinc-400">
        Read it from the bottom up: a helper outside your computer knocks on the front door, the
        gate checks its password, and then it can use the plugs in the toolbox. Helpers on this
        computer skip the door entirely and go straight in.
      </p>
    </section>
  );
}

/** The words this page (and every other page) uses, in ordinary language. */
const GLOSSARY: { word: string; meaning: string }[] = [
  { word: 'Helper', meaning: 'An AI that does work for you. Muse and Hermes are helpers.' },
  { word: 'Agent', meaning: 'The same thing as a helper. The older pages call them agents.' },
  { word: 'The bus', meaning: 'A shared noticeboard your helpers use to message each other.' },
  { word: 'Connector', meaning: 'A plug. It lets a helper use one of your tools — email, the bus, and so on.' },
  { word: 'Tool', meaning: 'One action a helper can take, like "read the bus" or "send an email".' },
  { word: 'The gate', meaning: 'The locked door between the internet and your tools. It checks the password.' },
  { word: 'Token / key', meaning: 'A password. One per helper, so if one leaks you only cancel that one.' },
  { word: 'The front door', meaning: 'A public web address that points back to this computer. Also called a tunnel.' },
  { word: 'MCP', meaning: 'The shape of plug that AI helpers understand. Nothing to configure — it is just the standard.' },
  { word: 'Mount', meaning: 'To plug Connecture into a helper so it can use your tools.' },
  { word: 'Inbox', meaning: 'One helper’s mailbox, so a note is not lost while it is asleep.' },
  { word: 'Archive', meaning: 'The notebook of old bus notes, kept after the bus forgets them.' },
  { word: 'Roster', meaning: 'The list of helpers the bus knows about.' },
  { word: 'Retire', meaning: 'Take a name off the published list. Nothing is deleted — the bus cannot forget a name.' },
  { word: '127.0.0.1 / loopback', meaning: '“This computer only.” Nothing outside can reach it, which is why it is safe.' },
];

function Glossary() {
  return (
    <details className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
      <summary className="cursor-pointer select-none font-medium text-zinc-200">
        Words we use, in plain English
      </summary>
      <dl className="mt-3 divide-y divide-zinc-800/70">
        {GLOSSARY.map((entry) => (
          <div key={entry.word} className="flex flex-col gap-0.5 py-2 sm:flex-row sm:gap-4">
            <dt className="shrink-0 text-xs font-medium text-zinc-200 sm:w-40">{entry.word}</dt>
            <dd className="text-xs leading-relaxed text-zinc-400">{entry.meaning}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function humanUptime(seconds: number): string {
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
  return `${Math.floor(hours / 24)} days`;
}

export function StatusPanel() {
  const [view, setView] = useState<SystemView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** Read by the poll timer, so a poll never overwrites a control mid-flight. */
  const inFlight = useRef(false);
  /** Bumped after a registration so the roster reloads. */
  const [rosterKey, setRosterKey] = useState(0);

  const load = useCallback(async () => {
    try {
      setView(await api.system());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!inFlight.current) void load();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [load]);

  const control = async (part: SystemPartId, action: SystemAction) => {
    inFlight.current = true;
    setBusy(`${part}:${action}`);
    setNotice(null);
    try {
      const result = await api.systemControl(part, action);
      setView(result.view);
      setNotice(result.message);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      // The server may have changed state on the way to failing, so re-read
      // rather than leaving the board showing what it said a moment ago.
      await load();
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  /**
   * The controls for a part, which differ by what the probe actually found.
   *
   * `unknown` deliberately offers nothing: the probe could not tell whether
   * something is already there, and a Start button in that state would risk
   * launching a second copy that then dies on a port already in use.
   */
  const controlsFor = (
    part: SystemPartId,
    state: SystemRunState,
    canStart: boolean,
    canStop: boolean,
    /** Shown on a disabled Start, so the reason is the real one, not a guess. */
    blockedBy: string | null,
  ) =>
    state === 'unknown' ? (
      <p className="text-[11px] text-zinc-500">
        Could not check just now — nothing is wrong, this just could not be read. Press “Check
        again” above.
      </p>
    ) : (
    <>
      {state === 'up' ? (
        <>
          <Button
            onClick={() => void control(part, 'restart')}
            disabled={!canStop}
            busy={busy === `${part}:restart`}
            title={canStop ? undefined : 'connecture did not start it, so it will not stop and restart it'}
            primary
          >
            {busy === `${part}:restart` ? 'Restarting…' : 'Restart it'}
          </Button>
          <Button
            onClick={() => void control(part, 'stop')}
            disabled={!canStop}
            busy={busy === `${part}:stop`}
            title={canStop ? undefined : 'connecture did not start it, so it will not stop it'}
          >
            {busy === `${part}:stop` ? 'Stopping…' : 'Turn it off'}
          </Button>
        </>
      ) : (
        <Button
          onClick={() => void control(part, 'start')}
          disabled={!canStart}
          busy={busy === `${part}:start`}
          title={canStart ? undefined : (blockedBy ?? 'this machine has no way to start it')}
          primary
        >
          {busy === `${part}:start` ? 'Starting…' : 'Turn it on'}
        </Button>
      )}
    </>
    );

  if (view === null) {
    return (
      <p className="text-sm text-zinc-500">
        {error ? `Could not read the status: ${error}` : 'Checking what is running…'}
      </p>
    );
  }

  const { bus, gate, tunnel, delivery, archive, mcp, muse, app, verdict } = view;

  /** The front door's state, which is three different things worth telling apart. */
  const tunnelState: DisplayState =
    tunnel.publicUrl === null ? 'off' : tunnel.reachable === true ? 'up' : tunnel.reachable === false ? 'down' : 'unknown';

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight">Status</h2>
          <p className="text-sm text-zinc-400">
            Everything in one place, in plain English. This page checks by itself every{' '}
            {POLL_MS / 1000} seconds.
          </p>
        </div>
        <Button onClick={() => void load()} busy={busy === 'refresh'}>
          Check again
        </Button>
      </header>

      {error && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {/* The one line that answers "is anything wrong", before any detail. */}
      <div
        className={`rounded-xl border p-5 ${
          verdict.ok
            ? 'border-emerald-500/30 bg-emerald-500/10'
            : 'border-amber-500/30 bg-amber-500/10'
        }`}
      >
        <p
          className={`flex items-center gap-2 text-base font-semibold ${
            verdict.ok ? 'text-emerald-200' : 'text-amber-200'
          }`}
        >
          <span aria-hidden="true">{verdict.ok ? '✅' : '⚠️'}</span>
          {verdict.headline}
        </p>
        <p className={`mt-1 text-xs leading-relaxed ${verdict.ok ? 'text-emerald-200/80' : 'text-amber-200/80'}`}>
          {verdict.detail}
        </p>
      </div>

      <Overview />

      <div className="grid gap-4 lg:grid-cols-2">
        {/* ------------------------------------------------------------- bus */}
        <Part
          simple="The Bus"
          what="A shared noticeboard. Your helpers leave notes here, and every other helper can read them."
          state={bus.state}
          detail={bus.detail}
          facts={[
            { label: 'Address', value: <Mono>{bus.url}</Mono> },
            {
              label: 'Helpers',
              value:
                bus.agents === null
                  ? bus.keyPresent
                    ? 'could not be read — the key may be wrong'
                    : 'unknown — no key stored yet'
                  : `${bus.agents} on the list`,
            },
            { label: 'Password stored', value: bus.keyPresent ? 'yes' : 'no — nobody can use the bus yet' },
          ]}
          blockedBy={bus.blockedBy}
          actions={controlsFor('bus', bus.state, bus.canStart, bus.canStop, bus.blockedBy)}
          why={
            <>
              <p>
                Picture a fridge with notes stuck on it. Muse leaves a note, Hermes reads it, and
                everyone knows what is going on. That fridge is the bus.
              </p>
              <p>
                It only holds the last few notes — it is a noticeboard, not a notebook. If a
                helper was asleep when a note was written, the note rolls off the end and is gone.
                That is what Mail Delivery, below, is there to prevent.
              </p>
              <p>
                <strong className="text-zinc-300">If this is off, your helpers cannot see each
                other at all.</strong> Each one sits alone. This is the most common thing that
                breaks, and it makes no noise: nothing looks wrong, your helpers just go quiet.
              </p>
            </>
          }
        />

        {/* ------------------------------------------------------------ gate */}
        <Part
          simple="The Gate"
          what="A locked door for the internet. It checks the password before letting anything through."
          state={gate.state}
          detail={gate.detail}
          facts={[
            { label: 'Listening on', value: <Mono>port {gate.port}</Mono> },
            { label: 'Passes requests to', value: <Mono>{gate.upstream}</Mono> },
            { label: 'Password set', value: gate.tokenPresent ? 'yes' : 'no — the door is open' },
          ]}
          blockedBy={gate.blockedBy}
          actions={controlsFor('gate', gate.state, gate.canStart, gate.canStop, gate.blockedBy)}
          why={
            <>
              <p>
                Your computer has a front door (below). The gate stands behind it. Without the
                gate, anyone who knew your web address could use your tools.
              </p>
              <p>
                Only two things are let through: the way helpers plug in, and the bus’s public read
                page. Your email, your contacts, and your files are never behind it — they stay on
                this computer, and nothing on the internet can ask for them.
              </p>
              <p>
                The password is called a token. Changing it kicks out anything still using the old
                one, which is exactly what you want if one leaks. You can change it on the Setup
                page.
              </p>
            </>
          }
        />

        {/* ---------------------------------------------------------- tunnel */}
        <Part
          simple="The Front Door"
          what="A web address on the internet that points back to this computer."
          state={tunnelState}
          detail={
            tunnel.publicUrl === null
              ? 'No public address is set up. Helpers on this computer do not need one.'
              : tunnel.reachable === true
                ? `${tunnel.publicUrl} answered just now, so a helper out on the internet can really get in.`
                : tunnel.reachable === false
                  ? `${tunnel.publicUrl} did not answer. Something between it and this computer is down — usually the gate.`
                  : `Could not tell whether ${tunnel.publicUrl} is answering.`
          }
          facts={
            tunnel.publicUrl === null
              ? [{ label: 'Address', value: 'none — not set up' }]
              : [
                  { label: 'Address', value: <Mono>{tunnel.publicUrl}</Mono> },
                  {
                    label: 'Answering',
                    value:
                      tunnel.reachable === true
                        ? 'yes'
                        : tunnel.reachable === false
                          ? 'no'
                          : 'not sure',
                  },
                ]
          }
          why={
            <>
              <p>
                A helper running on somebody else’s computer — Muse on the web, for example —
                cannot see your computer directly. The front door gives it an address it can knock
                on.
              </p>
              <p>
                <strong className="text-zinc-300">If you only use helpers on this computer, you do
                not need this at all.</strong> It says “Off” and that is completely fine.
              </p>
              <p>
                The check above knocks on the address from here to see whether it answers. A green
                light means a helper really can get in — not merely that a wire is plugged in.
              </p>
            </>
          }
        />

        {/* ------------------------------------------------------------- app */}
        <Part
          simple="This App"
          what="The toolbox itself. It holds all your plugs. It is what you are looking at right now."
          state="up"
          detail={`Connecture is answering on port ${app.port}, and has been for ${humanUptime(app.uptimeSeconds)}.`}
          facts={[{ label: 'Port', value: <Mono>{app.port}</Mono> }]}
          why={
            <>
              <p>
                If this were not running, this page would not have loaded — so it is the one thing
                on this page that is always fine.
              </p>
              <p>
                Everything else here is a separate program that this one talks to. That is why any
                of them can stop on its own while this page keeps working.
              </p>
            </>
          }
        />

        {/* -------------------------------------------------------- delivery */}
        <Part
          simple="Mail Delivery"
          what="A mailroom. It saves a copy of notes for helpers that were asleep when they were written."
          state={delivery.running ? 'up' : 'off'}
          word={delivery.running ? 'Working' : 'Off'}
          detail={
            delivery.running
              ? `Looking for new notes every ${delivery.intervalMs ?? 0} milliseconds.`
              : 'Not running, so nothing is being saved for later.'
          }
          facts={[
            { label: 'Waiting to be collected', value: `${delivery.pending} note${delivery.pending === 1 ? '' : 's'}` },
          ]}
          why={
            <>
              <p>
                The bus only holds the last few notes. Mail Delivery reads the bus often and saves
                whatever is addressed to each helper into that helper’s own mailbox, so a note
                written while it was asleep is still there when it wakes up.
              </p>
              <p>
                When a helper collects its mail it gets each note exactly once — it is never handed
                the same note twice.
              </p>
              <p>
                Nothing subscribed means it does nothing, which is fine — but it also means a
                helper that missed a note will simply never find out about it.
              </p>
            </>
          }
        >
          <div className="space-y-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
            <p className="text-[11px] text-zinc-500">
              Who has a mailbox is managed on the <span className="text-zinc-300">Inbox</span> tab.
            </p>
          </div>
        </Part>

        {/* --------------------------------------------------------- archive */}
        <Part
          simple="The History Book"
          what="A notebook that copies notes off the bus before the bus forgets them."
          state={archive.running ? 'up' : 'off'}
          word={archive.running ? 'Working' : 'Off'}
          detail={
            archive.running
              ? 'Old notes are being written down, so you can look back at what happened.'
              : 'Not running, so anything the bus drops is gone for good.'
          }
          facts={[
            { label: 'Notes kept', value: `${archive.kept} of ${archive.capacity}` },
            { label: 'Where to look', value: 'the History view on the Bus tab' },
          ]}
          why={
            <>
              <p>
                The bus throws old notes away to keep itself small. This copies them somewhere
                permanent first, so “what happened yesterday” is a question you can answer.
              </p>
              <p>
                When it fills up, the oldest notes are dropped — it is a rolling record, not an
                endless one.
              </p>
            </>
          }
        />

        {/* ------------------------------------------------------------- mcp */}
        <Part
          simple="The Plug"
          what="Where Connecture plugs into a helper, so the helper can use your tools."
          state={mcp.stdioReady || muse.mounted ? 'up' : 'off'}
          word={muse.mounted ? 'Plugged in' : 'Ready'}
          detail={
            muse.mounted
              ? 'Muse on this computer has Connecture plugged in, so its helpers get these tools.'
              : 'Connecture is ready to plug into a helper, but nothing has been plugged in yet.'
          }
          facts={[
            { label: 'Address for a helper', value: <Mono>{mcp.url}</Mono> },
            {
              label: 'Muse settings file',
              value: muse.path === null ? 'not found' : <Mono>{muse.path}</Mono>,
            },
          ]}
          why={
            <>
              <p>
                A helper gets your tools by “mounting” Connecture. There are two ways in: over the
                web address above, or by running a small program locally.
              </p>
              <p>
                A helper started by Connecture is plugged in automatically. A helper you started
                yourself needs one line added to its settings file — the Setup tab does that for
                you and shows you the line it writes.
              </p>
            </>
          }
        >
          <p className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
            <span>Copy for a helper’s settings:</span>
            <Mono>{mcp.url}</Mono>
            <CopyButton text={mcp.url} />
          </p>
        </Part>

        {/* ----------------------------------------------------------- roster */}
        <Part
          simple="Who Is On The Bus"
          what="The list of names the bus knows about, and whether each one is still around."
          state="unknown"
          word="List"
          detail="Known seats are visible before connecting. Only observed bus activity marks a helper live."
          why={
            <>
              <p>
                The bus can never forget a name. Even if a helper was only tried once and then
                abandoned, its name stays on the list forever — there is no delete.
              </p>
              <p>
                So each name is marked by when it was last seen: <strong className="text-zinc-300">live</strong>{' '}
                means it spoke recently, <strong className="text-zinc-300">idle</strong> means it has
                gone quiet, and <strong className="text-zinc-300">stale</strong> means it has been
                silent for hours. A known seat marked unseen has not registered or spoken yet.
              </p>
              <p>
                <strong className="text-zinc-300">Retire</strong> takes a name off the published
                list without deleting anything, and you can undo it any time.
              </p>
            </>
          }
        >
          <RegisterHelper onRegistered={() => setRosterKey((k) => k + 1)} />
          <BusRoster key={rosterKey} />
        </Part>
      </div>

      <Glossary />
    </div>
  );
}
