'use client';

import type { JoinAdmitted, MeetingLobby, WaitingGuest } from '@interject/contracts';
import { ChatCircle, MonitorArrowUp, Users, X } from '@phosphor-icons/react';
import { ConnectionState } from 'livekit-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AGENT_STATE } from '@/lib/agent-state';
import { type ApiFailure, api } from '@/lib/api';
import { changeSettings, useSettings } from '@/lib/settings';
import { play } from '@/lib/sounds';
import { useRoom } from '@/lib/use-room';
import { clock, voiceColor } from '@/lib/voices';
import { QuickSettings } from '../settings/later';
import { Shortcuts } from '../settings/Shortcuts';
import { Alert, type Question } from '../ui/Alert';
import { Avatar } from '../ui/Avatar';
import { Pebble } from '../ui/Pebble';
import { Sheet } from '../ui/Sheet';
import { Dock } from './Dock';
import type { Start } from './GreenRoom';
import { Panel, type PanelTab } from './Panel';
import { Stage } from './Stage';
import { useLevel } from './Tiles';

interface Props {
  session: JoinAdmitted;
  lobby: MeetingLobby;
  start: Start;
  onLeft: (reason: string) => void;
}

export function CallRoom({ session, lobby, start, onLeft }: Props) {
  const call = useRoom(session, start, onLeft);
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const settings = useSettings();
  const [captionsOn, setCaptionsOn] = useState(settings.captions);
  const [showSettings, setShowSettings] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [asking, setAsking] = useState<Question | null>(null);
  const [seen, setSeen] = useState(0);
  const [startedAt] = useState(() => Date.now());

  const me = call.people.find((p) => p.isMe);
  const agent = call.people.find((p) => p.isAgent);
  const agentName = lobby.agentName ?? 'Nova';
  const { toast } = call;

  useEffect(() => {
    if (panel === 'chat') setSeen(call.messages.length);
  }, [panel, call.messages.length]);
  useEffect(() => {
    if (agent) setInviting(false);
  }, [agent]);

  const host = useCallback(
    async (f: () => Promise<unknown>) => {
      try {
        await f();
      } catch (e) {
        setInviting(false);
        toast((e as ApiFailure).message, { bad: true });
      }
    },
    [toast],
  );
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${location.origin}/m/${lobby.code}`);
      toast('Meeting link copied');
    } catch {
      toast(`${location.origin}/m/${lobby.code}`);
    }
  };
  const openPanel = (tab: PanelTab) => setPanel((p) => (p === tab ? null : tab));

  // ---- keyboard
  const latest = useRef({ call, me, agent, openPanel, spaceToTalk: settings.spaceToTalk });
  latest.current = { call, me, agent, openPanel, spaceToTalk: settings.spaceToTalk };
  useEffect(() => {
    let talking = false;
    const typing = (e: KeyboardEvent) =>
      (e.target as HTMLElement).closest('input, textarea, select, [contenteditable], dialog, .menu') !== null;
    const down = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      // Escape also closes the panel while writing in it.
      const writing = (e.target as HTMLElement).closest('input, textarea') !== null;
      if (typing(e) && !(e.key === 'Escape' && writing && !document.querySelector('dialog[open]'))) return;
      const { call, me, agent, openPanel, spaceToTalk } = latest.current;
      const key = e.key.toLowerCase();
      // Space on a focused button presses it, as everywhere else.
      if (key === ' ' && !(e.target as HTMLElement).closest('button, a')) {
        e.preventDefault();
        if (me && !me.micOn && spaceToTalk) {
          talking = true;
          void call.setMic(true);
        }
      } else if (key === 'm') void call.setMic(!me?.micOn);
      else if (key === 'v') void call.setCamera(!me?.camera);
      else if (key === 's') void call.setScreen(!me?.screen);
      else if (key === 'h') call.raise(!me?.handUp);
      else if (key === 'c' && agent) setCaptionsOn((c) => !c);
      else if (key === 't') {
        e.preventDefault();
        openPanel('chat');
      } else if (key === 'p') openPanel('people');
      else if (key === 'e') openPanel('effects');
      else if (key === '?') setShortcuts(true);
      else if (key === 'escape') setPanel(null);
    };
    const stopTalking = () => {
      if (!talking) return;
      talking = false;
      void latest.current.call.setMic(false);
    };
    const up = (e: KeyboardEvent) => e.key === ' ' && stopTalking();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    // Switching windows with Space held never sends a key-up, and must not leave the microphone on.
    window.addEventListener('blur', stopTalking);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', stopTalking);
    };
  }, []);

  const others = call.people.filter((p) => !p.isMe);
  const toasts = panel === 'chat' ? call.toasts.filter((t) => !t.chat) : call.toasts;
  const unread = panel === 'chat' ? 0 : call.messages.slice(seen).filter((m) => !m.isMe).length;
  const agentTile = { room: call.room, name: agentName, state: call.agentState, hand: call.agentHand };

  return (
    <div className={panel ? 'call with-panel' : 'call'} data-captions={settings.captionSize}>
      <main id="main" className={captionsOn && agent ? 'call-main with-captions' : 'call-main'}>
        <h1 className="hidden-label">{lobby.title}</h1>
        <Stage
          people={call.people}
          hideSelf={settings.hideSelf}
          pinned={pinned}
          agentTile={agentTile}
          onPin={setPinned}
          onMute={session.isHost ? (p) => host(() => api.mutePerson(session.meetingId, p.id)) : undefined}
          onRemove={
            session.isHost
              ? (p) =>
                  setAsking({
                    title: `Remove ${p.name}?`,
                    text: 'They won’t be let back in from the same browser.',
                    action: 'Remove',
                    run: () => host(() => api.removePerson(session.meetingId, p.id)),
                  })
              : undefined
          }
        />

        <div className="over-top">
          {call.connection !== ConnectionState.Connected && (
            <p className="pill" role="status">
              <span className="spinner" />
              {call.connection === ConnectionState.Connecting ? 'Connecting' : 'Connection dropped, reconnecting'}
            </p>
          )}
          {me?.screen && (
            <p className="pill sharing">
              <MonitorArrowUp size={18} weight="fill" /> You’re sharing your screen
              <button type="button" className="btn small" onClick={() => call.setScreen(false)}>
                Stop
              </button>
            </p>
          )}
          {call.needsTap && (
            <button type="button" className="btn primary" onClick={call.startAudio}>
              Turn on sound
            </button>
          )}
          {session.isHost && lobby.waitingRoom && <WaitingRoom meetingId={session.meetingId} onError={host} />}
        </div>

        {others.length === 0 && call.connection === ConnectionState.Connected && (
          <div className="alone">
            <h2>You’re the only one here</h2>
            <p className="soft">Send this link to the people you want in the meeting.</p>
            <button type="button" className="btn primary" onClick={copyLink}>
              Copy meeting link
            </button>
          </div>
        )}

        <div className="over-bottom">
          <ul className="toasts" aria-live="polite">
            {toasts.map((t) => (
              <li key={t.id} className={t.bad ? 'toast bad' : 'toast'}>
                {t.from && <b>{t.from}</b>} {t.text}
              </li>
            ))}
          </ul>
        </div>
        {captionsOn && agent && (
          <Captions captions={call.captions} slotOf={(id) => call.people.find((p) => p.id === id)?.slot ?? 0} />
        )}
        <div className="reactions" aria-hidden="true">
          {call.reactions.map((r) => (
            <span key={r.id} style={{ left: `${r.left}%` }}>
              {r.emoji}
              <small>{r.name}</small>
            </span>
          ))}
        </div>
      </main>

      {panel && (
        <Panel
          tab={panel}
          onTab={setPanel}
          onClose={() => setPanel(null)}
          call={call}
          unread={unread}
          agent={agent}
          agentName={lobby.agentName}
          isHost={session.isHost}
          inviting={inviting}
          onInvite={() => {
            setInviting(true);
            void host(() => api.inviteAgent(session.meetingId));
          }}
          onDismiss={() => host(() => api.dismissAgent(session.meetingId))}
          onMute={(p) => host(() => api.mutePerson(session.meetingId, p.id))}
        />
      )}

      <footer className="call-foot">
        <div className="foot-title">
          <b>{lobby.title}</b>
          <Elapsed since={startedAt} />
        </div>
        <Dock
          call={call}
          me={me}
          isHost={session.isHost}
          captionsOn={captionsOn}
          hasAgent={Boolean(agent)}
          onCaptions={() => {
            setCaptionsOn(!captionsOn);
            changeSettings({ captions: !captionsOn });
          }}
          onCopyLink={copyLink}
          onShortcuts={() => setShortcuts(true)}
          onSettings={() => setShowSettings(true)}
          onEffects={() => {
            if (!me?.camera) void call.setCamera(true);
            setPanel('effects');
          }}
          onEnd={() =>
            setAsking({
              title: 'End the meeting for everyone?',
              text: 'Everyone leaves, and this link stops working.',
              action: 'End meeting',
              run: () => host(() => api.endMeeting(session.meetingId)),
            })
          }
        />
        <div className="foot-panels">
          <button
            type="button"
            className={panel === 'people' ? 'round on' : 'round'}
            aria-pressed={panel === 'people'}
            aria-label="People"
            title="People (P)"
            onClick={() => openPanel('people')}
          >
            <Users size={23} weight={panel === 'people' ? 'fill' : 'regular'} />
            <span className="count">{call.people.length}</span>
          </button>
          <button
            type="button"
            className={panel === 'chat' ? 'round on' : 'round'}
            aria-pressed={panel === 'chat'}
            aria-label="Chat"
            title="Chat (T)"
            onClick={() => openPanel('chat')}
          >
            <ChatCircle size={23} weight={panel === 'chat' ? 'fill' : 'regular'} />
            {unread > 0 && <span className="count new">{unread}</span>}
          </button>
          {lobby.agentName && (
            <button
              type="button"
              className={panel === 'nova' ? 'round on' : 'round'}
              aria-pressed={panel === 'nova'}
              aria-label={agentName}
              title={agentName}
              onClick={() => openPanel('nova')}
            >
              <NovaButton
                room={call.room}
                id={agent?.id ?? ''}
                mood={agent ? AGENT_STATE[call.agentState].mood : 'muted'}
              />
            </button>
          )}
        </div>
      </footer>

      <Alert ask={asking} onDone={() => setAsking(null)} />
      <Sheet title="Keyboard shortcuts" open={shortcuts} onClose={() => setShortcuts(false)}>
        <div className="sheet-body">
          <Shortcuts />
        </div>
      </Sheet>
      <Sheet title="Settings" open={showSettings} onClose={() => setShowSettings(false)}>
        <QuickSettings
          inCall
          onEffects={() => {
            setShowSettings(false);
            if (!me?.camera) void call.setCamera(true);
            setPanel('effects');
          }}
        />
      </Sheet>
    </div>
  );
}

function NovaButton({
  room,
  id,
  mood,
}: {
  room: Parameters<typeof useLevel>[0];
  id: string;
  mood: Parameters<typeof Pebble>[0]['mood'];
}) {
  return <Pebble size={36} mood={mood ?? 'idle'} level={useLevel(room, id)} />;
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular">{clock(now - since)}</span>;
}

/** The last two things said, gone a few seconds after the talking stops. */
function Captions({
  captions,
  slotOf,
}: {
  captions: ReturnType<typeof useRoom>['captions'];
  slotOf: (id: string) => number;
}) {
  const [quiet, setQuiet] = useState(true);
  useEffect(() => {
    if (captions.length === 0) return;
    setQuiet(false);
    const timer = setTimeout(() => setQuiet(true), 6000);
    return () => clearTimeout(timer);
  }, [captions]);
  const recent = captions.filter((c) => c.text).slice(-2);
  if (quiet || recent.length === 0) return null;
  return (
    <div className="captions">
      {recent.map((c) => (
        <p key={c.id}>
          <b style={{ color: voiceColor(slotOf(c.speakerId), c.isAgent) }}>{c.speakerName}</b>
          <span>
            <span>{c.text}</span>
          </span>
        </p>
      ))}
    </div>
  );
}

function WaitingRoom({ meetingId, onError }: { meetingId: string; onError: (f: () => Promise<unknown>) => void }) {
  const [guests, setGuests] = useState<WaitingGuest[]>([]);
  const known = useRef(new Set<string>());
  // A list asked for before a decision can arrive after it, and must not bring the guest back.
  const decided = useRef(new Set<string>());
  useEffect(() => {
    const look = () =>
      api.waiting(meetingId).then(
        (list) => {
          if (list.some((g) => !known.current.has(g.id))) play('waiting');
          for (const g of list) known.current.add(g.id);
          setGuests(list.filter((g) => !decided.current.has(g.id)));
        },
        () => {},
      );
    void look();
    const timer = setInterval(look, 3000);
    return () => clearInterval(timer);
  }, [meetingId]);
  const decide = (g: WaitingGuest, admit: boolean) => {
    decided.current.add(g.id);
    setGuests((all) => all.filter((x) => x.id !== g.id));
    onError(async () => {
      try {
        await api.admit(meetingId, g.id, admit);
      } catch (e) {
        decided.current.delete(g.id);
        throw e;
      }
    });
  };
  if (guests.length === 0) return null;
  return (
    <section className="waiting-card" aria-label="Waiting to join">
      {guests.map((g) => (
        <div key={g.id}>
          <Avatar name={g.name} size="2.25rem" slot={4} />
          <p>
            <b>{g.name}</b> wants to join
          </p>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Turn ${g.name} away`}
            onClick={() => decide(g, false)}
          >
            <X size={18} weight="bold" />
          </button>
          <button type="button" className="btn primary small" onClick={() => decide(g, true)}>
            Let in
          </button>
        </div>
      ))}
    </section>
  );
}
