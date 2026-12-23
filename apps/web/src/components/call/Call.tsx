'use client';

import type { JoinAdmitted, MeetingLobby } from '@interject/contracts';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { later, whenIdle } from '@/lib/later';
import { getSettings } from '@/lib/settings';
import { day, time } from '@/lib/voices';
import { Brand } from '../ui/Brand';
import { GreenRoom, type Start } from './GreenRoom';

/** Fetched while people check their camera, so it is there when they join. */
const CallRoom = later(() => import('./CallRoom').then((m) => m.CallRoom));

type Stage =
  | { at: 'loading' }
  | { at: 'missing'; reason: string }
  | { at: 'green' }
  | { at: 'waiting'; name: string }
  | { at: 'in'; session: JoinAdmitted }
  | { at: 'left'; reason: string; session: JoinAdmitted | null };

const ASK_EVERY = 2500;

/** Lives for as long as the tab, so a reload does not put a guest back in the waiting room. */
const ticket = {
  get: (code: string) => {
    try {
      return sessionStorage.getItem(`interject:ticket:${code}`) ?? undefined;
    } catch {
      return undefined;
    }
  },
  set: (code: string, id: string) => {
    try {
      sessionStorage.setItem(`interject:ticket:${code}`, id);
    } catch {}
  },
};

export function Call({ code }: { code: string }) {
  const [stage, setStage] = useState<Stage>({ at: 'loading' });
  const [lobby, setLobby] = useState<MeetingLobby | null>(null);
  const [error, setError] = useState('');
  /** Null until the browser's own settings are read, so a camera that should stay off never opens. */
  const [start, setStart] = useState<Start | null>(null);
  const mine = useRef<string | undefined>(undefined);

  useEffect(() => {
    const { joinMuted, joinCameraOff } = getSettings();
    setStart({ mic: !joinMuted, camera: !joinCameraOff });
    mine.current = ticket.get(code);
    api.lobby(code).then(
      (l) => {
        setLobby(l);
        setStage(
          l.status === 'ended' ? { at: 'left', reason: 'This meeting has ended', session: null } : { at: 'green' },
        );
      },
      (e: ApiFailure) => setStage({ at: 'missing', reason: e.message }),
    );
  }, [code]);

  const join = useCallback(
    async (name: string) => {
      setError('');
      try {
        const r = await api.join(code, { name, ...(mine.current ? { admissionId: mine.current } : {}) });
        if (r.admissionId) {
          mine.current = r.admissionId;
          ticket.set(code, r.admissionId);
        }
        setStage(r.status === 'admitted' ? { at: 'in', session: r } : { at: 'waiting', name });
      } catch (e) {
        const f = e as ApiFailure;
        if (f.code === 'not_admitted') setStage({ at: 'left', reason: f.message, session: null });
        else if (f.code === 'meeting_ended') setStage({ at: 'left', reason: 'This meeting has ended', session: null });
        else setError(f.fields.name ? 'Enter your name.' : f.message);
      }
    },
    [code],
  );

  const ready = stage.at === 'green';
  useEffect(() => (ready ? whenIdle(CallRoom.preload) : undefined), [ready]);

  const waitingAs = stage.at === 'waiting' ? stage.name : null;
  useEffect(() => {
    if (waitingAs === null) return;
    const timer = setInterval(() => void join(waitingAs), ASK_EVERY);
    return () => clearInterval(timer);
  }, [waitingAs, join]);

  if (stage.at === 'in' && lobby && start) {
    return (
      <Suspense fallback={<div className="call" />}>
        <CallRoom
          session={stage.session}
          lobby={lobby}
          start={start}
          onLeft={(reason) => {
            const mine = stage.session.isHost && reason === 'The host ended the meeting';
            setStage({ at: 'left', reason: mine ? 'You ended the meeting' : reason, session: stage.session });
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="before">
      <header className="bar">
        <Brand />
      </header>
      <main id="main" className="before-main">
        {stage.at === 'missing' && (
          <div className="message">
            <h1>Can’t open this meeting</h1>
            <p className="soft">{stage.reason} Check the link, or ask the host for a new one.</p>
            <Link href="/" className="btn">
              Go to the start page
            </Link>
          </div>
        )}
        {(stage.at === 'green' || stage.at === 'waiting') && lobby && start && (
          <GreenRoom
            lobby={lobby}
            start={start}
            waiting={stage.at === 'waiting'}
            error={error}
            onStart={setStart}
            onJoin={join}
            onCancel={() => setStage({ at: 'green' })}
          />
        )}
        {stage.at === 'left' && lobby && (
          <div className="message">
            <h1>{stage.reason}</h1>
            <p className="soft">
              {lobby.title}
              {lobby.scheduledFor && `. ${day(lobby.scheduledFor)} at ${time(lobby.scheduledFor)}`}
            </p>
            <div className="row" style={{ justifyContent: 'center' }}>
              {stage.session && !/ended|removed/.test(stage.reason) && (
                <button type="button" className="btn primary" onClick={() => setStage({ at: 'green' })}>
                  Join again
                </button>
              )}
              {stage.session?.isHost ? (
                <Link href={`/meetings/${stage.session.meetingId}`} className="btn">
                  Notes and transcript
                </Link>
              ) : (
                <Link href="/" className="btn">
                  Go to the start page
                </Link>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
