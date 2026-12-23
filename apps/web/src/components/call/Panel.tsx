'use client';

import {
  ArrowUp,
  HandPalm,
  Lightning,
  Microphone,
  MicrophoneSlash,
  Play,
  SignOut,
  SpeakerSlash,
  Stop,
  X,
} from '@phosphor-icons/react';
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { AGENT_STATE } from '@/lib/agent-state';
import { KIND } from '@/lib/decisions';
import type { Call, Person } from '@/lib/use-room';
import { time, voiceColor } from '@/lib/voices';
import { Effects } from '../settings/later';
import { Avatar } from '../ui/Avatar';
import { Linked } from '../ui/Linked';
import { Pebble } from '../ui/Pebble';
import { Segments } from '../ui/Segments';
import { useLevel } from './Tiles';

export type PanelTab = 'chat' | 'people' | 'transcript' | 'nova' | 'effects';

interface Props {
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  onClose: () => void;
  call: Call;
  unread: number;
  agent: Person | undefined;
  /** Null when this meeting has no AI. */
  agentName: string | null;
  isHost: boolean;
  inviting: boolean;
  onInvite: () => void;
  onDismiss: () => void;
  onMute: (p: Person) => void;
}

export function Panel(props: Props) {
  const { tab, onTab, onClose, call, unread, agentName } = props;
  const tabs: Array<{ id: PanelTab; label: string; dot?: boolean }> = [
    { id: 'chat', label: 'Chat', dot: unread > 0 },
    { id: 'people', label: 'People' },
    ...(agentName
      ? [
          { id: 'transcript' as const, label: 'Transcript' },
          { id: 'nova' as const, label: agentName },
        ]
      : []),
  ];
  return (
    <aside className="panel" aria-label="Side panel">
      <header>
        {tab === 'effects' ? (
          <h2>Backgrounds and effects</h2>
        ) : (
          <Segments label="Panel" value={tab} options={tabs} onChange={onTab} />
        )}
        <button type="button" className="icon-btn" aria-label="Close panel" onClick={onClose}>
          <X size={17} weight="bold" />
        </button>
      </header>
      {tab === 'chat' && <Chat call={call} agentName={props.agent ? agentName : null} />}
      {tab === 'people' && <People {...props} />}
      {tab === 'transcript' && <Transcript call={call} here={Boolean(props.agent)} agentName={agentName ?? ''} />}
      {tab === 'nova' && <Nova {...props} />}
      {tab === 'effects' && (
        <div className="panel-body">
          <Effects track={call.myCamera} />
        </div>
      )}
    </aside>
  );
}

/** Follows new items, unless the reader has scrolled up to look at something. */
function useFollow(changed: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the content changes
  useEffect(() => {
    const el = ref.current;
    if (el && (first.current || el.scrollHeight - el.scrollTop - el.clientHeight < 180)) el.scrollTop = el.scrollHeight;
    first.current = false;
  }, [changed]);
  return ref;
}

function Chat({ call, agentName }: { call: Call; agentName: string | null }) {
  const [draft, setDraft] = useState('');
  const list = useFollow(call.messages);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);
  const send = (e?: FormEvent) => {
    e?.preventDefault();
    call.say(draft);
    setDraft('');
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };
  return (
    <>
      <div className="panel-body chat" ref={list}>
        {call.messages.length === 0 && (
          <p className="empty">
            Messages reach everyone who is in the call now.
            {agentName && ` Write “@${agentName}” to ask it something without interrupting.`}
          </p>
        )}
        {call.messages.map((m, i) => {
          const before = call.messages[i - 1];
          const same =
            before && before.from === m.from && before.isPrivate === m.isPrivate && m.at - before.at < 120_000;
          return (
            <div key={m.id} className={['bubble', m.isMe && 'mine', m.isAgent && 'nova'].filter(Boolean).join(' ')}>
              {!same && (
                <small>
                  {m.from}, {time(m.at)}
                  {m.isPrivate && ', only to you'}
                </small>
              )}
              <p>
                <Linked text={m.text} />
              </p>
            </div>
          );
        })}
      </div>
      <form className="composer" onSubmit={send}>
        <textarea
          ref={input}
          rows={1}
          value={draft}
          maxLength={2000}
          placeholder="Message everyone"
          aria-label="Message everyone"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" aria-label="Send" disabled={!draft.trim()}>
          <ArrowUp size={18} weight="bold" />
        </button>
      </form>
    </>
  );
}

function People({ call, isHost, onMute, agentName }: Props) {
  // Raised hands first: they are waiting for a turn.
  const people = call.people.toSorted((a, b) => Number(b.handUp) - Number(a.handUp));
  return (
    <ul className="panel-body people">
      {people.map((p) => (
        <li key={p.id}>
          {p.isAgent ? (
            <Pebble size={40} mood={AGENT_STATE[call.agentState].mood} />
          ) : (
            <Avatar name={p.name} photo={p.photo} slot={p.slot} size="2.5rem" />
          )}
          <span>
            {p.isAgent ? agentName : p.name}
            {p.isMe && ' (you)'}
            {p.isAgent && <small>AI, {AGENT_STATE[call.agentState].label.toLowerCase()}</small>}
            {(p.title || p.pronouns) && <small>{[p.title, p.pronouns].filter(Boolean).join(', ')}</small>}
            {p.screen && <small>Sharing a screen</small>}
          </span>
          {p.handUp && <HandPalm size={20} weight="fill" className="tag-hand" aria-label="Hand raised" />}
          {!p.isAgent &&
            (p.micOn ? (
              isHost && !p.isMe ? (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Mute ${p.name}`}
                  title="Mute"
                  onClick={() => onMute(p)}
                >
                  <Microphone size={19} weight="fill" />
                </button>
              ) : (
                <span className="icon-btn">
                  <Microphone size={19} weight="fill" aria-label="Microphone on" />
                </span>
              )
            ) : (
              <span className="icon-btn">
                <MicrophoneSlash size={19} aria-label="Microphone off" />
              </span>
            ))}
        </li>
      ))}
    </ul>
  );
}

function Transcript({ call, here, agentName }: { call: Call; here: boolean; agentName: string }) {
  const list = useFollow(call.captions);
  const said = call.captions.filter((c) => c.text);
  return (
    <div className="panel-body transcript" ref={list}>
      {said.length === 0 && (
        <p className="empty">
          {here ? 'What people say appears here.' : `The transcript starts when ${agentName} joins.`}
        </p>
      )}
      {said.map((c, i) => {
        const slot = call.people.find((p) => p.id === c.speakerId)?.slot ?? 0;
        return (
          <p key={c.id} className={c.final ? '' : 'live'}>
            {said[i - 1]?.speakerId !== c.speakerId && (
              <b style={{ color: voiceColor(slot, c.isAgent) }}>{c.speakerName}</b>
            )}
            {c.text}
          </p>
        );
      })}
    </div>
  );
}

function Nova({ call, agent, agentName, isHost, inviting, onInvite, onDismiss, onTab }: Props) {
  const level = useLevel(call.room, agent?.id ?? '');
  const muted = call.agentState === 'muted';
  const speaking = call.agentState === 'speaking' || call.agentState === 'ducked';
  if (!agent) {
    return (
      <div className="panel-body nova-away">
        <Pebble size={120} mood="muted" />
        <h2>{agentName} isn’t here</h2>
        {isHost ? (
          <button type="button" className="btn primary" onClick={onInvite} disabled={inviting}>
            {inviting && <span className="spinner" />}
            {inviting ? 'Joining' : `Bring in ${agentName}`}
          </button>
        ) : (
          <p className="soft">Only the host can bring it in.</p>
        )}
      </div>
    );
  }
  return (
    <div className="panel-body nova-panel">
      <div className="nova-head">
        <Pebble size={96} mood={AGENT_STATE[call.agentState].mood} level={level} />
        <div>
          <h2>{AGENT_STATE[call.agentState].label}</h2>
          <p className="small soft">
            {call.agentHand
              ? sentence(call.agentHand)
              : call.latency
                ? `Last answer began ${(call.latency.totalMs / 1000).toFixed(1)} s after the question`
                : `Say “${agentName}” to ask it something`}
          </p>
        </div>
      </div>
      <div className="nova-actions">
        <button
          type="button"
          onClick={() => (speaking ? call.command('stop') : call.command('speak_now'))}
          disabled={muted}
        >
          {speaking ? <Stop size={20} weight="fill" /> : <Play size={20} weight="fill" />}
          {speaking ? 'Stop' : 'Ask to speak'}
        </button>
        <button type="button" onClick={() => call.command(muted ? 'unmute' : 'mute')}>
          <SpeakerSlash size={20} weight={muted ? 'fill' : 'regular'} />
          {muted ? 'Unmute' : 'Mute'}
        </button>
        <button
          type="button"
          disabled={call.catchingUp}
          onClick={() => {
            call.command('catch_up');
            onTab('chat');
          }}
        >
          {call.catchingUp ? <span className="spinner" /> : <Lightning size={20} weight="fill" />}
          Catch me up
        </button>
        {isHost && (
          <button type="button" onClick={onDismiss}>
            <SignOut size={20} />
            Send away
          </button>
        )}
      </div>
      <h3>Why it spoke or stayed quiet</h3>
      {call.decisions.length === 0 && <p className="small soft">Its choices appear here as people talk.</p>}
      <ol className="why">
        {call.decisions.map((d) => (
          <li key={`${d.at}-${d.kind}`}>
            <b>{KIND[d.kind] ?? d.kind}</b>
            {sentence(d.reason)}
            {d.speakerName && (
              <small>
                {d.speakerName}
                {d.confidence !== undefined && `, ${Math.round(d.confidence * 100)}% likely meant for ${agentName}`}
              </small>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

const sentence = (s: string) => `${s[0]?.toUpperCase() ?? ''}${s.slice(1)}`;
