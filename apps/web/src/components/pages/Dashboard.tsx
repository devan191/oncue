'use client';

import type { MeetingSummary } from '@interject/contracts';
import { CalendarPlus, CaretRight, Link as LinkIcon, VideoCamera } from '@phosphor-icons/react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { useInBrowser, useLoad } from '@/lib/use-load';
import { day, time } from '@/lib/voices';
import { Pebble } from '../ui/Pebble';
import { Sheet } from '../ui/Sheet';
import { useUser } from './AppFrame';
import { JoinWithCode } from './JoinWithCode';
import { MeetingForm } from './MeetingForm';

const HOUR = 3_600_000;
const lastTime = (m: MeetingSummary) => m.endedAt ?? m.createdAt;

export function Dashboard({ initial }: { initial: MeetingSummary[] | null }) {
  const router = useRouter();
  const { user } = useUser();
  const inBrowser = useInBrowser();
  const load = useCallback(() => api.meetings(), []);
  const { data, error } = useLoad(load, { key: 'meetings', initial, poll: () => 30_000 });
  const [planning, setPlanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [copied, setCopied] = useState('');

  const startNow = useCallback(async () => {
    setBusy(true);
    setProblem('');
    try {
      const m = await api.createMeeting({});
      router.push(`/m/${m.code}`);
    } catch (e) {
      setProblem((e as ApiFailure).message);
      setBusy(false);
    }
  }, [router]);

  useEffect(() => {
    if (!new URLSearchParams(location.search).has('new')) return;
    history.replaceState(null, '', '/meetings');
    void startNow();
  }, [startNow]);

  if (!inBrowser) return <main id="main" className="dash" />;
  const open = data?.filter((m) => m.status === 'open') ?? [];
  const planned = open.filter((m) => m.scheduledFor && Date.parse(m.scheduledFor) > Date.now() - 3 * HOUR);
  const upcoming = planned.sort((a, b) => Date.parse(a.scheduledFor ?? '') - Date.parse(b.scheduledFor ?? ''));
  // By the time each line shows. The planned time would put a meeting that was held early above later ones.
  const earlier = (data?.filter((m) => !planned.includes(m)) ?? []).sort(
    (a, b) =>
      Number(b.status === 'open') - Number(a.status === 'open') || Date.parse(lastTime(b)) - Date.parse(lastTime(a)),
  );
  const copy = async (m: MeetingSummary) => {
    await navigator.clipboard.writeText(`${location.origin}/m/${m.code}`).catch(() => {});
    setCopied(m.id);
    setTimeout(() => setCopied(''), 1800);
  };

  return (
    <>
      <main id="main" className="dash">
        <section className="dash-now">
          <Now />
          <div className="stack">
            <button type="button" className="btn primary large" onClick={startNow} disabled={busy}>
              {busy ? <span className="spinner" /> : <VideoCamera size={22} weight="fill" />}
              Start a meeting
            </button>
            <button type="button" className="btn large" onClick={() => setPlanning(true)}>
              <CalendarPlus size={22} />
              Plan a meeting
            </button>
            <JoinWithCode />
            {problem && (
              <p className="problem" role="alert">
                {problem}
              </p>
            )}
          </div>
        </section>

        <section className="dash-list stack-lg">
          {error && (
            <p className="notice bad" role="alert">
              {error.message}
            </p>
          )}
          {data?.length === 0 && (
            <div className="first">
              <Pebble size={132} />
              <h2>{user.assistant.name} is ready for its first meeting</h2>
              <p className="soft">
                Start one now, or <Link href="/settings/assistant">tell {user.assistant.name} what it should know</Link>{' '}
                first.
              </p>
            </div>
          )}
          {upcoming.length > 0 && (
            <div>
              <h2>Upcoming</h2>
              <ul className="cards">
                {upcoming.map((m) => (
                  <li key={m.id} className="card-row">
                    <Link href={`/meetings/${m.id}`} className="cover">
                      <span className="hidden-label">{m.title}</span>
                    </Link>
                    <span className="when">
                      <b>{time(m.scheduledFor ?? '')}</b>
                      {day(m.scheduledFor ?? '')}
                    </span>
                    <span className="what">
                      <b>{m.title}</b>
                      <small>{who(m)}</small>
                    </span>
                    <button type="button" className="btn small" onClick={() => copy(m)}>
                      <LinkIcon size={16} /> {copied === m.id ? 'Copied' : 'Copy link'}
                    </button>
                    <Link href={`/m/${m.code}`} className="btn small primary">
                      Join
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {earlier.length > 0 && (
            <div>
              <h2>Recent</h2>
              <ul className="lines">
                {earlier.map((m) => (
                  <li key={m.id}>
                    <Link href={`/meetings/${m.id}`}>
                      <span className="what">
                        <b>{m.title}</b>
                        <small>{who(m)}</small>
                      </span>
                      <span className="soft small">
                        {m.status === 'open' ? 'Still open' : `${day(lastTime(m))}, ${time(lastTime(m))}`}
                      </span>
                      <CaretRight size={14} weight="bold" className="soft" />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </main>

      <Sheet title="Plan a meeting" open={planning} onClose={() => setPlanning(false)}>
        <MeetingForm
          user={user}
          onCancel={() => setPlanning(false)}
          onSave={async (input) => {
            const m = await api.createMeeting(input);
            router.push(`/meetings/${m.id}`);
          }}
        />
      </Sheet>
    </>
  );
}

const who = (m: MeetingSummary) =>
  !m.agentEnabled ? 'Without AI' : m.mode === 'delegate' ? `${m.agentName} stands in for you` : `With ${m.agentName}`;

function Now() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 5000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="now">
      <h1>{now ? time(now) : '\u00a0'}</h1>
      <p className="soft">
        {now ? now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }) : '\u00a0'}
      </p>
    </div>
  );
}
