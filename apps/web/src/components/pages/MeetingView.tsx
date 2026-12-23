'use client';

import type { MeetingDetail } from '@interject/contracts';
import {
  ArrowsClockwise,
  CalendarPlus,
  CaretLeft,
  ChatText,
  Copy,
  DotsThree,
  DownloadSimple,
  Notepad,
  PencilSimple,
  Stop,
  Trash,
} from '@phosphor-icons/react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useCallback, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { useInBrowser, useLoad } from '@/lib/use-load';
import { clock, day, time } from '@/lib/voices';
import { Alert, type Question } from '../ui/Alert';
import { Avatar } from '../ui/Avatar';
import { Field } from '../ui/Field';
import { Linked } from '../ui/Linked';
import { Menu } from '../ui/Menu';
import { Pebble } from '../ui/Pebble';
import { Sheet } from '../ui/Sheet';
import { useUser } from './AppFrame';
import { Download } from './Download';
import { MeetingForm, nextHour } from './MeetingForm';

export function MeetingView({ id, initial }: { id: string; initial: MeetingDetail | null }) {
  const router = useRouter();
  const { user } = useUser();
  const inBrowser = useInBrowser();
  const load = useCallback(() => api.meeting(id), [id]);
  const {
    data: m,
    error,
    reload,
  } = useLoad(load, {
    key: `meeting ${id}`,
    initial,
    poll: (d) => (d.status === 'open' ? 5000 : d.recapStatus === 'queued' || d.recapStatus === 'running' ? 2000 : null),
  });
  const [copied, setCopied] = useState('');
  const [failed, setFailed] = useState('');
  const [editing, setEditing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [repeating, setRepeating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [asking, setAsking] = useState<Question | null>(null);

  if (!m || !inBrowser) {
    return (
      <main id="main" className="page">
        {error && (
          <div className="message">
            <h1>{error.message}</h1>
            <Link href="/meetings" className="btn">
              All meetings
            </Link>
          </div>
        )}
      </main>
    );
  }

  const act = (f: () => Promise<unknown>) => () => {
    setFailed('');
    f().then(reload, (e: ApiFailure) => setFailed(e.message));
  };
  const link = `${location.origin}/m/${m.code}`;
  const copy = async (what: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopied(what);
    setTimeout(() => setCopied(''), 1800);
  };
  /** The same words as the text file, ready to paste into a message. */
  const copyText = (what: 'notes' | 'transcript') => {
    setFailed('');
    const text = api
      .exportMeeting(m.id, 'txt', { notes: what === 'notes', transcript: what === 'transcript', times: true })
      .then(async ({ file }) => new Blob([await file.text()], { type: 'text/plain' }));
    // Safari only allows copying at the click itself, so the clipboard gets the promise and not the result.
    navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]).then(
      () => {
        setCopied(what);
        setTimeout(() => setCopied(''), 1800);
      },
      () => setFailed(`The ${what} could not be copied. Try Download instead.`),
    );
  };
  const remove = () =>
    setAsking({
      title: `Delete “${m.title}”?`,
      text: 'Its notes and transcript go too. This can’t be undone.',
      action: 'Delete',
      run: async () => {
        try {
          await api.deleteMeeting(m.id);
          router.replace('/meetings');
        } catch (e) {
          setFailed((e as ApiFailure).message);
        }
      },
    });
  const open = m.status === 'open';

  return (
    <>
      <Alert ask={asking} onDone={() => setAsking(null)} />
      <main id="main" className="page stack-lg">
        <header className="stack">
          <Link href="/meetings" className="back">
            <CaretLeft size={14} weight="bold" /> Meetings
          </Link>
          <div className="row between" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
            <h1>{m.title}</h1>
            <Menu label="Meeting options" button={<DotsThree size={26} weight="bold" />}>
              {open && (
                <button type="button" onClick={() => setEditing(true)}>
                  <PencilSimple size={18} /> Edit
                </button>
              )}
              {open && (
                <button type="button" onClick={act(() => api.endMeeting(m.id))}>
                  <Stop size={18} /> End meeting
                </button>
              )}
              {m.recap && (
                <button type="button" onClick={() => copyText('notes')}>
                  <Notepad size={18} /> Copy notes
                </button>
              )}
              {m.turns.length > 0 && (
                <button type="button" onClick={() => copyText('transcript')}>
                  <ChatText size={18} /> Copy transcript
                </button>
              )}
              {m.turns.length > 0 && (
                <button type="button" onClick={() => setDownloading(true)}>
                  <DownloadSimple size={18} /> Download
                </button>
              )}
              {!open && (
                <button type="button" onClick={() => setRepeating(true)}>
                  <ArrowsClockwise size={18} /> Meet again
                </button>
              )}
              {!open && (
                <button type="button" onClick={() => setRenaming(true)}>
                  <PencilSimple size={18} /> Rename
                </button>
              )}
              <hr />
              <button type="button" className="bad" onClick={remove}>
                <Trash size={18} /> Delete
              </button>
            </Menu>
          </div>
          <div className="row between">
            <p className="soft">{summaryLine(m)}</p>
            <p className="soft" role="status">
              {copied === 'notes' && 'Notes copied'}
              {copied === 'transcript' && 'Transcript copied'}
            </p>
          </div>
          {failed && (
            <p className="problem" role="alert">
              {failed}
            </p>
          )}
        </header>

        {open && (
          <section className="invite">
            <div className="stack-sm">
              <h2>Invite people</h2>
              <p className="link-text">{link.replace(/^https?:\/\//, '')}</p>
            </div>
            <div className="row">
              <button type="button" className="btn" onClick={() => copy('link', link)}>
                <Copy size={18} /> {copied === 'link' ? 'Copied' : 'Copy link'}
              </button>
              {m.scheduledFor && (
                <a className="btn" href={googleCalendar(m, link)} target="_blank" rel="noreferrer">
                  <CalendarPlus size={18} /> Add to Google Calendar
                </a>
              )}
              <Link href={`/m/${m.code}`} className="btn primary">
                Join
              </Link>
            </div>
            {m.attendanceError && <p className="problem">{`${m.agent.name} could not join: ${m.attendanceError}`}</p>}
          </section>
        )}

        {!open && m.agent.enabled && <Recap m={m} onRetry={act(() => api.retryRecap(m.id))} />}

        {(m.turns.length > 0 || !open) && (
          <section className="stack">
            <h2>Transcript</h2>
            {m.turns.length === 0 ? (
              <p className="soft">{m.agent.name} wasn’t in this call, so nothing was written down.</p>
            ) : (
              <Transcript m={m} />
            )}
          </section>
        )}
      </main>

      <Sheet title="Download" open={downloading} onClose={() => setDownloading(false)}>
        <Download meeting={m} onClose={() => setDownloading(false)} />
      </Sheet>
      <Sheet title="Meet again" open={repeating} onClose={() => setRepeating(false)}>
        <MeetingForm
          user={user}
          // What somebody had to report last time is old news.
          initial={{
            title: m.title,
            scheduledFor: nextHour().toISOString(),
            waitingRoom: m.waitingRoom,
            agent: { ...m.agent, brief: { ...m.agent.brief, update: '' } },
          }}
          action="Create meeting"
          onCancel={() => setRepeating(false)}
          onSave={async (v) => {
            const next = await api.createMeeting(v);
            setRepeating(false);
            router.push(`/meetings/${next.id}`);
          }}
        />
      </Sheet>
      <Sheet title="Rename" open={renaming} onClose={() => setRenaming(false)}>
        <Rename
          title={m.title}
          onCancel={() => setRenaming(false)}
          onSave={async (title) => {
            await api.updateMeeting(m.id, { title });
            await reload();
            setRenaming(false);
          }}
        />
      </Sheet>
      <Sheet title="Edit meeting" open={editing} onClose={() => setEditing(false)}>
        <MeetingForm
          user={user}
          initial={m}
          onCancel={() => setEditing(false)}
          onSave={async (v) => {
            await api.updateMeeting(m.id, v);
            setEditing(false);
            await reload();
          }}
        />
      </Sheet>
    </>
  );
}

function Rename(p: { title: string; onSave: (title: string) => Promise<void>; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const title = String(new FormData(e.currentTarget).get('title')).trim();
    if (!title) return setProblem('Give it a name.');
    if (title === p.title) return p.onCancel();
    setBusy(true);
    try {
      await p.onSave(title);
    } catch (err) {
      setProblem((err as ApiFailure).message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate style={{ display: 'contents' }}>
      <div className="sheet-body stack">
        <Field
          label="Title"
          name="title"
          defaultValue={p.title}
          maxLength={120}
          // React leaves this attribute out, and without it a dialog starts at its close button.
          ref={(input) => input?.setAttribute('autofocus', '')}
          onFocus={(e) => e.currentTarget.select()}
          error={problem}
        />
      </div>
      <footer className="sheet-foot">
        <button type="button" className="btn" onClick={p.onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          Rename
        </button>
      </footer>
    </form>
  );
}

function summaryLine(m: MeetingDetail): string {
  const when = m.endedAt
    ? `Ended ${day(m.endedAt).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())} at ${time(m.endedAt)}`
    : m.scheduledFor
      ? `${day(m.scheduledFor)} at ${time(m.scheduledFor)}`
      : `Created ${day(m.createdAt)} at ${time(m.createdAt)}`;
  const { agent } = m;
  if (!agent.enabled) return `${when}, without AI`;
  return `${when}, ${agent.mode === 'delegate' ? `${agent.name} stands in for ${agent.principalName}` : `with ${agent.name}`}`;
}

function Recap({ m, onRetry }: { m: MeetingDetail; onRetry: () => void }) {
  const { recap } = m;
  if (!recap) {
    const waiting = m.recapStatus === 'queued' || m.recapStatus === 'running';
    return (
      <section className="recap-wait" role="status">
        <Pebble size={72} mood={waiting ? 'thinking' : 'muted'} />
        {waiting ? (
          <p>{m.agent.name} is writing the notes. Long meetings take a minute.</p>
        ) : (
          <>
            <p>The notes could not be written. The transcript is complete.</p>
            <button type="button" className="btn" onClick={onRetry}>
              Try again
            </button>
          </>
        )}
      </section>
    );
  }
  const absent = m.mode === 'delegate' ? m.agent.principalName : null;
  return (
    <section className="stack-lg">
      <p className="recap-lead">{recap.summary}</p>
      {recap.openQuestions.length > 0 && (
        <div className="questions">
          <h2>{absent ? `Waiting for an answer from ${absent}` : 'Still open'}</h2>
          <ul>
            {recap.openQuestions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="recap-columns">
        {recap.actionItems.length > 0 && (
          <div>
            <h2>To do</h2>
            <ul className="todo">
              {recap.actionItems.map((a) => (
                <li key={a.task}>
                  <Avatar name={a.owner} size="2rem" slot={a.owner.length} />
                  <span>
                    {a.task}
                    <small>
                      {a.owner}
                      {a.due && `, ${a.due}`}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {recap.decisions.length > 0 && (
          <div>
            <h2>Decided</h2>
            <ul className="decided">
              {recap.decisions.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function Transcript({ m }: { m: MeetingDetail }) {
  const start = Date.parse(m.turns[0]?.startedAt ?? m.createdAt);
  return (
    <ul className="talk">
      {m.turns.map((t, i) => (
        <li key={t.id}>
          <span className="soft tabular small">{clock(Date.parse(t.startedAt) - start)}</span>
          <span>
            {m.turns[i - 1]?.speakerName !== t.speakerName && (
              <b className={t.isAgent ? 'nova-name' : ''}>{t.speakerName}</b>
            )}
            <Linked text={t.text} />
            {t.interrupted && <span className="soft"> (cut off)</span>}
            {t.viaChat && <span className="soft"> (in the chat)</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function googleCalendar(m: MeetingDetail, link: string): string {
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const start = Date.parse(m.scheduledFor ?? '');
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: m.title,
    dates: `${stamp(start)}/${stamp(start + 30 * 60_000)}`,
    details: `Join: ${link}`,
    location: link,
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}
