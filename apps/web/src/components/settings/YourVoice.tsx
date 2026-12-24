'use client';

import {
  ONLINE_VOICE_SERVICE,
  type UserView,
  VOICE_LINES_NEEDED,
  type VoiceClipView,
  type VoiceView,
  voiceLines,
} from '@interject/contracts';
import { ArrowCounterClockwise, Check, Microphone, Pause, Play, Stop, Trash } from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { explain } from '@/lib/devices';
import { useLoad } from '@/lib/use-load';
import { type Recorder, record } from '@/lib/voice-recorder';
import { day } from '@/lib/voices';
import { Alert, type Question } from '../ui/Alert';
import { Switch } from '../ui/Field';
import { Pebble } from '../ui/Pebble';

const WORKING = new Set(['queued', 'working']);

/** Teaching Nova the owner's voice: agree, read a few lines, listen, and let it get better from there. */
export function YourVoice({ user }: { user: UserView }) {
  const { data, error, reload, show } = useLoad(api.voice, {
    key: 'voice',
    poll: (d) => (d.voice && WORKING.has(d.voice.status) ? 1500 : null),
  });
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState('');
  const [asking, setAsking] = useState<Question | null>(null);
  const sound = useSound();
  const nova = user.assistant.name;

  if (!data) return error ? <p className="problem">{error.message}</p> : null;
  const { voice, maker } = data;
  const online = maker === 'online';
  const act = async (f: () => Promise<unknown>) => {
    setProblem('');
    try {
      await f();
    } catch (e) {
      setProblem((e as ApiFailure).message);
    }
    await reload();
  };
  const set = (change: Partial<Pick<VoiceView, 'useInStandIn' | 'learning'>>) => {
    if (voice) show({ ...data, voice: { ...voice, ...change } });
    void act(() => api.updateVoice(change));
  };
  const busy = voice !== null && WORKING.has(voice.status);
  // Recordings made for this server only are never sent anywhere without a second yes.
  const asked = voice !== null && (!online || voice.onlineAgreed);
  const reading = asked && maker !== null && !busy && (recording || !voice.usable);

  return (
    <>
      {!maker && <Unavailable nova={nova} />}
      {maker && !asked && (
        <Agreement
          nova={nova}
          online={online}
          recorded={(voice?.clips.length ?? 0) >= VOICE_LINES_NEEDED}
          onAgree={() => act(() => api.agreeToVoice(online))}
        />
      )}
      {asked && maker && busy && <Making voice={voice} nova={nova} online={online} />}
      {voice?.status === 'failed' && (
        <p className="problem" role="alert">
          {voice.problem}
        </p>
      )}
      {reading && (
        <Reading
          voice={voice}
          lines={voiceLines(user.name, nova)}
          onSaved={reload}
          sound={sound}
          onDone={() =>
            act(async () => {
              await api.buildVoice();
              setRecording(false);
            })
          }
          {...(voice.usable ? { onCancel: () => setRecording(false) } : {})}
        />
      )}
      {maker && voice?.usable && !recording && (
        <Copy voice={voice} nova={nova} sound={sound} busy={busy} onAgain={() => setRecording(true)} />
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {maker && voice?.usable && (
        <section className="card">
          <h2>How it is used</h2>
          <div className="rows">
            <Switch
              label="Speak in my voice when standing in for me"
              hint={`Only in meetings where ${nova} stands in for you and you are not there. It always says first that it is an AI and that this is a copy.`}
              checked={voice.useInStandIn}
              onChange={(e) => set({ useInStandIn: e.target.checked })}
            />
            {!online && (
              <Switch
                label="Keep improving from my meetings"
                hint={`While you are signed in, ${nova} keeps a few of your clearest moments from each meeting, checks that they are really you, and uses them to improve the copy. Nobody else is recorded.`}
                checked={voice.learning}
                onChange={(e) => set({ learning: e.target.checked })}
              />
            )}
          </div>
        </section>
      )}
      {voice?.usable && voice.history.length > 1 && <History voice={voice} />}
      {voice && voice.clips.length > 0 && !reading && (
        <Recordings clips={voice.clips} sound={sound} onDelete={(id) => act(() => api.removeVoiceClip(id))} />
      )}
      {voice && (
        <section className="card">
          <div className="set-row">
            <span>
              <b>Delete my voice</b>
              <small>
                Removes the copy, every recording and your agreement.
                {voice.onlineAgreed && ` Nothing is sent to ${ONLINE_VOICE_SERVICE.name} after that.`}
              </small>
            </span>
            <button
              type="button"
              className="btn small danger"
              onClick={() =>
                setAsking({
                  title: 'Delete your voice?',
                  text: 'The copy and all recordings are gone at once. This can’t be undone.',
                  action: 'Delete',
                  run: () => {
                    sound.stop();
                    setRecording(false);
                    return act(api.deleteVoice);
                  },
                })
              }
            >
              Delete…
            </button>
          </div>
        </section>
      )}
      <Alert ask={asking} onDone={() => setAsking(null)} />
    </>
  );
}

function Unavailable({ nova }: { nova: string }) {
  return (
    <section className="card voice-intro">
      <Pebble size={72} mood="idle" />
      <h2>Not available here</h2>
      <p className="soft">
        This server cannot copy voices at the moment. {nova} still stands in for you, in its own voice.
      </p>
    </section>
  );
}

function Agreement({
  nova,
  online,
  recorded,
  onAgree,
}: {
  nova: string;
  online: boolean;
  /** There are enough recordings from before, so agreeing is all that is left to do. */
  recorded: boolean;
  onAgree: () => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const { name, privacy } = ONLINE_VOICE_SERVICE;
  return (
    <section className="card voice-intro">
      <Pebble size={72} mood="speaking" />
      <h2>{nova} can speak in your voice</h2>
      <p className="soft">
        When {nova} stands in for you, your team hears you instead of a stranger. Read five short lines, and {nova}{' '}
        makes a copy that says new things the way you say them.
      </p>
      <ul className="voice-facts">
        {online ? (
          <>
            <li>
              <b>Your recordings go to another company, {name}.</b> Each time {nova} speaks in your voice, a short
              recording of you and the words to say are sent there.
            </li>
            <li>
              This uses their free service. They may keep what they receive and use it to improve their product. Read{' '}
              <a href={privacy} target="_blank" rel="noreferrer">
                their privacy policy
              </a>
              .
            </li>
          </>
        ) : (
          <li>The copy is made and kept where {nova} runs. What you record here does not go to another company.</li>
        )}
        <li>{nova} always says that it is an AI and that the voice is a copy.</li>
        <li>
          {online
            ? `You can delete everything here at any time, and nothing more is sent. What ${name} already has is up to them.`
            : 'You can delete everything at any time.'}
        </li>
      </ul>
      <label className="agree">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span>This is my own voice, and I agree that {nova} may use a copy of it in my meetings.</span>
      </label>
      {online && (
        <label className="agree">
          <input type="checkbox" checked={sending} onChange={(e) => setSending(e.target.checked)} />
          <span>I agree that my recordings are sent to {name} for this.</span>
        </label>
      )}
      <button type="button" className="btn primary" disabled={!agreed || (online && !sending)} onClick={onAgree}>
        {recorded ? 'Make my voice' : 'Start recording'}
      </button>
    </section>
  );
}

/** One line at a time, in large type, like a teleprompter. */
function Reading({
  voice,
  lines,
  sound,
  onSaved,
  onDone,
  onCancel,
}: {
  voice: VoiceView;
  lines: string[];
  sound: Sound;
  onSaved: () => Promise<void>;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const recorded = lines.map((_, i) => voice.clips.find((c) => c.line === i));
  const missing = recorded.findIndex((c) => !c);
  const [at, setAt] = useState(Math.max(missing, 0));
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'saving'>('idle');
  const [advice, setAdvice] = useState('');
  const recorder = useRef<Recorder | null>(null);
  const wave = useRef<HTMLCanvasElement>(null);
  const levels = useRef<number[]>([]);
  useEffect(() => () => recorder.current?.cancel(), []);
  const count = recorded.filter(Boolean).length;
  const here = recorded[at];

  const finish = async () => {
    const r = recorder.current;
    recorder.current = null;
    if (!r) return;
    setState('saving');
    try {
      const take = await r.finish();
      setAdvice(take.advice);
      if (!take.advice) {
        await api.addVoiceLine(at, take.wav);
        await onSaved();
        const next = recorded.findIndex((c, i) => !c && i !== at);
        if (next >= 0) setAt(next);
      }
    } catch (e) {
      setAdvice((e as Error).message);
    }
    setState('idle');
  };
  const start = async () => {
    sound.stop();
    setAdvice('');
    setState('starting');
    levels.current = [];
    let voiced = 0;
    let quiet = 0;
    try {
      recorder.current = await record((level) => {
        levels.current.push(level);
        draw(wave.current, levels.current);
        // Stops by itself a moment after the line has been read.
        if (level > 0.07) {
          voiced++;
          quiet = 0;
        } else quiet++;
        if ((voiced > 60 && quiet > 60) || levels.current.length > 40 * 19) void finish();
      });
      setState('recording');
    } catch (e) {
      setAdvice(explain(e as Error, 'microphone'));
      setState('idle');
    }
  };

  return (
    <section className="card reading">
      <div className="reading-top">
        <ol className="reading-dots" aria-label={`${count} of ${lines.length} lines recorded`}>
          {lines.map((l, i) => (
            <li key={l}>
              <button
                type="button"
                aria-label={`Line ${i + 1}${recorded[i] ? ', recorded' : ''}`}
                aria-current={i === at ? 'step' : undefined}
                disabled={state !== 'idle'}
                onClick={() => {
                  setAt(i);
                  setAdvice('');
                }}
              >
                {recorded[i] ? <Check size={13} weight="bold" /> : i + 1}
              </button>
            </li>
          ))}
        </ol>
        {onCancel && (
          <button type="button" className="btn small" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      <p className="reading-line">{lines[at]}</p>
      <div className="wave" aria-hidden="true" data-on={state === 'recording'}>
        <canvas ref={wave} />
      </div>
      <p className="small soft reading-advice" role="status">
        {advice ||
          (state === 'recording'
            ? 'Listening. It stops by itself when you have finished.'
            : here
              ? 'Recorded. Read it again if you are not happy with it.'
              : 'Talk the way you talk to your team, not the way you read aloud.')}
      </p>
      <div className="row reading-actions">
        {state === 'recording' ? (
          <button type="button" className="btn danger large" onClick={() => void finish()}>
            <Stop size={20} weight="fill" /> Done
          </button>
        ) : (
          <button
            type="button"
            className={here ? 'btn large' : 'btn primary large'}
            disabled={state !== 'idle'}
            onClick={start}
          >
            {state === 'idle' ? (
              here ? (
                <ArrowCounterClockwise size={20} />
              ) : (
                <Microphone size={20} weight="fill" />
              )
            ) : (
              <span className="spinner" />
            )}
            {here ? 'Read again' : 'Record this line'}
          </button>
        )}
        {here && state === 'idle' && (
          <PlayButton sound={sound} src={`/api/v1/voice/clips/${here.id}`} label="Listen" large />
        )}
      </div>
      {count >= VOICE_LINES_NEEDED && (
        <footer className="reading-foot">
          <p className="small soft">
            {count === lines.length
              ? 'All lines recorded.'
              : `That is enough to start. Reading all ${lines.length} makes the copy better.`}
          </p>
          <button
            type="button"
            className={count === lines.length ? 'btn primary' : 'btn'}
            disabled={state !== 'idle'}
            onClick={onDone}
          >
            Make my voice
          </button>
        </footer>
      )}
    </section>
  );
}

function Making({ voice, nova, online }: { voice: VoiceView; nova: string; online: boolean }) {
  return (
    <section className="card voice-intro" aria-live="polite">
      <Pebble size={72} mood="thinking" />
      <h2>{voice.usable ? 'Improving your voice' : 'Making your voice'}</h2>
      <p className="soft">
        {voice.problem ||
          (voice.status === 'queued'
            ? `Waiting for ${nova}. If it is in a meeting, that comes first.`
            : online
              ? 'This takes a few seconds.'
              : `${nova} tries several versions and keeps the one that sounds most like you. This takes a minute or so.`)}
      </p>
    </section>
  );
}

const closeness = (match: number) =>
  match >= 0.75 ? 'Very close to you' : match >= 0.6 ? 'Close to you' : 'You can tell it is meant to be you';

function Copy({
  voice,
  nova,
  sound,
  busy,
  onAgain,
}: {
  voice: VoiceView;
  nova: string;
  sound: Sound;
  busy: boolean;
  onAgain: () => void;
}) {
  const percent = voice.match === null ? null : Math.round(voice.match * 100);
  return (
    <section className="card copy">
      {percent === null ? (
        <Pebble size={72} mood="speaking" />
      ) : (
        <div className="copy-score" role="img" aria-label={`Match: ${percent} percent`}>
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="44" pathLength="100" />
            <circle cx="50" cy="50" r="44" pathLength="100" strokeDasharray={`${percent} 100`} />
          </svg>
          <b>{percent}%</b>
        </div>
      )}
      <div className="stack-sm">
        <h2>{voice.match === null ? 'Your voice is ready' : closeness(voice.match)}</h2>
        <p className="small soft">
          {voice.match === null
            ? `Made with ${ONLINE_VOICE_SERVICE.name}. Listen to it and decide whether it sounds like you.`
            : 'Measured by a model that tells speakers apart. 100% would be as close as your own recordings are to each other.'}
        </p>
        <div className="row">
          <PlayButton
            sound={sound}
            src={`/api/v1/voice/sample?v=${voice.version}`}
            label={`Hear ${nova} as you`}
            main
          />
          <button type="button" className="btn" disabled={busy} onClick={onAgain}>
            Record more
          </button>
        </div>
      </div>
    </section>
  );
}

function History({ voice }: { voice: VoiceView }) {
  const latest = voice.history.slice(-6).reverse();
  return (
    <section className="card">
      <h2>How it got better</h2>
      <ul className="rows history">
        {latest.map((h) => (
          <li key={h.at} className="set-row">
            <span>
              <b>{h.meeting ? `After “${h.meeting}”` : 'From your recordings'}</b>
              <small>
                {day(h.at)}, chosen from {Math.round(h.seconds)} seconds of you
              </small>
            </span>
            <span className="history-bar" style={{ '--match': h.match } as React.CSSProperties}>
              <i />
              {Math.round(h.match * 100)}%
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Recordings({
  clips,
  sound,
  onDelete,
}: {
  clips: VoiceClipView[];
  sound: Sound;
  onDelete: (id: string) => void;
}) {
  return (
    <section className="card">
      <h2>What {clips.some((c) => c.source === 'meeting') ? 'it learned from' : 'you recorded'}</h2>
      <ul className="rows">
        {clips.map((c) => (
          <li key={c.id} className="set-row">
            <span>
              <b>
                {c.source === 'recorded' ? `Line ${(c.line ?? 0) + 1}` : `“${c.meetingTitle ?? 'A deleted meeting'}”`}
              </b>
              <small>
                {day(c.createdAt)}, {Math.round(c.seconds)} seconds
              </small>
            </span>
            <span className="set-value">
              <PlayButton sound={sound} src={`/api/v1/voice/clips/${c.id}`} label="Play" quiet />
              <button
                type="button"
                className="btn small icon"
                aria-label="Delete this recording"
                onClick={() => {
                  sound.stop();
                  onDelete(c.id);
                }}
              >
                <Trash size={16} />
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- playing

type Sound = ReturnType<typeof useSound>;

/** One player for the page, so two recordings never talk over each other. */
function useSound() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState('');
  const stop = useCallback(() => {
    audio.current?.pause();
    audio.current = null;
    setPlaying('');
  }, []);
  useEffect(() => stop, [stop]);
  const toggle = (src: string) => {
    const same = playing === src;
    stop();
    if (same) return;
    const a = new Audio(src);
    a.onended = a.onerror = stop;
    audio.current = a;
    setPlaying(src);
    a.play().catch(stop);
  };
  return { playing, toggle, stop };
}

function PlayButton({
  sound,
  src,
  label,
  main,
  large,
  quiet,
}: {
  sound: Sound;
  src: string;
  label: string;
  main?: boolean;
  large?: boolean;
  /** Only the symbol is shown. */
  quiet?: boolean;
}) {
  const on = sound.playing === src;
  const Icon = on ? Pause : Play;
  const kind = [main && 'primary', large && 'large', quiet && 'small icon'].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={`btn ${kind}`}
      aria-label={quiet ? label : undefined}
      onClick={() => sound.toggle(src)}
    >
      <Icon size={large ? 20 : 16} weight="fill" />
      {!quiet && (on ? 'Stop' : label)}
    </button>
  );
}

/** The newest sound on the right, moving left, in the colour of the text around it. */
function draw(canvas: HTMLCanvasElement | null, levels: number[]) {
  const c = canvas?.getContext('2d');
  if (!canvas || !c) return;
  const scale = devicePixelRatio;
  const { width, height } = canvas.getBoundingClientRect();
  if (canvas.width !== Math.round(width * scale)) canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  c.scale(scale, scale);
  c.fillStyle = getComputedStyle(canvas).color;
  for (let x = width - 3, i = levels.length - 1; x > 0 && i >= 0; x -= 5, i--) {
    const h = Math.max(3, (levels[i] as number) * height);
    c.beginPath();
    c.roundRect(x, (height - h) / 2, 3, h, 1.5);
    c.fill();
  }
}
