'use client';

import {
  CalendarBlank,
  CaretLeft,
  CaretRight,
  GearSix,
  Keyboard,
  Microphone,
  ShieldCheck,
  VideoCamera,
  Waveform,
} from '@phosphor-icons/react';
import Link from 'next/link';
import { useSelectedLayoutSegment } from 'next/navigation';
import type { MouseEvent, ReactNode } from 'react';
import { useUser } from '../pages/AppFrame';
import { Avatar } from '../ui/Avatar';
import { Pebble } from '../ui/Pebble';
import { isSection, type Section } from './sections';

const LABEL: Record<Exclude<Section, 'profile' | 'assistant'>, [string, ReactNode, string]> = {
  general: ['General', <GearSix key="i" size={17} weight="fill" />, '#7d7d84'],
  video: ['Video and effects', <VideoCamera key="i" size={17} weight="fill" />, '#1f9d4d'],
  audio: ['Audio', <Microphone key="i" size={17} weight="fill" />, '#e0453a'],
  meetings: ['Meetings', <CalendarBlank key="i" size={17} weight="fill" />, '#d97a08'],
  voice: ['Your voice', <Waveform key="i" size={17} weight="bold" />, '#8a4fd3'],
  shortcuts: ['Keyboard shortcuts', <Keyboard key="i" size={17} weight="fill" />, '#55555c'],
  account: ['Sign-in and security', <ShieldCheck key="i" size={17} weight="fill" />, '#2f6fd6'],
};

/** The part of the browser's Navigation API that is used here. TypeScript does not know it yet, nor do older browsers. */
interface Visits {
  currentEntry: { index: number } | null;
  entries(): Array<{ url: string | null }>;
}

/** To the page from before the settings, however many sections were looked at. Without one, the link leads to the meetings. */
function goBack(e: MouseEvent) {
  const { navigation } = window as { navigation?: Visits };
  if (!navigation || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const here = navigation.currentEntry?.index ?? 0;
  const before = navigation
    .entries()
    .slice(0, here)
    .findLastIndex(({ url }) => url !== null && !/^\/settings(\/|$)/.test(new URL(url).pathname));
  if (before < 0) return;
  e.preventDefault();
  history.go(before - here);
}

/**
 * Laid out like the system settings: a list on the left, one subject on the right. On a phone, one at a time.
 * The list stays where it is while the subject changes.
 */
export function SettingsFrame({ children }: { children: ReactNode }) {
  const { user } = useUser();
  const segment = useSelectedLayoutSegment();
  const section = segment && isSection(segment) ? segment : null;
  const at = section ?? 'profile';
  const title =
    at === 'profile' ? 'Profile' : at === 'assistant' ? user.assistant.name : LABEL[at as keyof typeof LABEL][0];
  const item = (id: Section, icon: ReactNode, text: ReactNode) => (
    <Link
      key={id}
      href={`/settings/${id}`}
      aria-current={at === id ? 'page' : undefined}
      className={id === 'profile' ? 'side-item me' : 'side-item'}
    >
      {icon}
      <span>{text}</span>
      <CaretRight size={14} weight="bold" className="narrow-only-inline" />
    </Link>
  );
  const plain = (id: keyof typeof LABEL) => {
    const [label, icon, color] = LABEL[id];
    return item(
      id,
      <i className="side-icon" style={{ background: color }}>
        {icon}
      </i>,
      label,
    );
  };

  return (
    <div className={section ? 'settings chosen' : 'settings'}>
      <div className="side">
        <Link href="/meetings" className="back" onClick={goBack}>
          <CaretLeft size={14} weight="bold" /> Back
        </Link>
        <h1>Settings</h1>
        <nav aria-label="Settings">
          {item(
            'profile',
            <Avatar name={user.name} photo={user.photo} size="2.75rem" />,
            <>
              <b>{user.name}</b>
              <small>{user.title || user.email}</small>
            </>,
          )}
          <div className="side-group">
            {plain('general')}
            {plain('video')}
            {plain('audio')}
            {plain('meetings')}
          </div>
          <div className="side-group">
            {item('assistant', <Pebble size={27} />, user.assistant.name)}
            {plain('voice')}
            {plain('shortcuts')}
            {plain('account')}
          </div>
        </nav>
      </div>
      <main id="main" className="settings-main">
        <Link href="/settings" className="back narrow-only">
          <CaretLeft size={14} weight="bold" /> Settings
        </Link>
        <h2 className="settings-title">{title}</h2>
        {children}
      </main>
    </div>
  );
}
