'use client';

import type { UserView } from '@interject/contracts';
import { Suspense, useEffect, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { later, whenIdle } from '@/lib/later';
import { useInBrowser } from '@/lib/use-load';
import { useUser } from '../pages/AppFrame';
import { Switch } from '../ui/Field';
import { Profile } from './Profile';
import { Shortcuts } from './Shortcuts';
import type { Section } from './sections';

const Account = later(() => import('./Account').then((m) => m.Account));
const Assistant = later(() => import('./Assistant').then((m) => m.Assistant));
const YourVoice = later(() => import('./YourVoice').then((m) => m.YourVoice));
const GeneralSettings = later(() => import('./device').then((m) => m.GeneralSettings));
const VideoSettings = later(() => import('./device').then((m) => m.VideoSettings));
const AudioSettings = later(() => import('./device').then((m) => m.AudioSettings));

const LATER: Partial<Record<Section, { preload: () => void }>> = {
  general: GeneralSettings,
  video: VideoSettings,
  audio: AudioSettings,
  assistant: Assistant,
  voice: YourVoice,
  account: Account,
};

export function SettingsSection({ section }: { section: Section }) {
  const inBrowser = useInBrowser();
  const [cameFromServer] = useState(!inBrowser);
  // The chosen section first, and the others before anybody clicks on them.
  if (inBrowser) LATER[section]?.preload();
  useEffect(
    () =>
      whenIdle(() => {
        for (const s of Object.values(LATER)) s.preload();
      }),
    [],
  );
  // Most of this is about this browser: its cameras, its saved choices, its time zone.
  if (!inBrowser) return null;
  const chosen = <Chosen section={section} />;
  // On the way from another page there is no placeholder on purpose: the old page is shown until this one is ready.
  return cameFromServer ? <Suspense>{chosen}</Suspense> : chosen;
}

function Chosen({ section }: { section: Section }) {
  const { user, reload } = useUser();
  switch (section) {
    case 'profile':
      return <Profile user={user} onChange={reload} />;
    case 'general':
      return <GeneralSettings />;
    case 'video':
      return <VideoSettings />;
    case 'audio':
      return <AudioSettings />;
    case 'meetings':
      return <Meetings />;
    case 'assistant':
      return <Assistant user={user} onChange={reload} />;
    case 'voice':
      return <YourVoice user={user} />;
    case 'shortcuts':
      return (
        <section className="card">
          <Shortcuts />
        </section>
      );
    case 'account':
      return <Account user={user} onChange={reload} />;
  }
}

function Meetings() {
  const { user, reload, show } = useUser();
  const [problem, setProblem] = useState('');
  const save = (change: Partial<Pick<UserView, 'defaults' | 'assistant'>>) => {
    setProblem('');
    show({ ...user, ...change });
    api
      .updateMe(change)
      .catch((e: ApiFailure) => setProblem(e.message))
      .finally(reload);
  };
  return (
    <section className="card">
      <div className="rows">
        <Switch
          label="Waiting room"
          hint="Guests wait until you let them in. You can change it for each meeting."
          checked={user.defaults.waitingRoom}
          onChange={(e) => save({ defaults: { ...user.defaults, waitingRoom: e.target.checked } })}
        />
        <Switch
          label={`Bring ${user.assistant.name} to new meetings`}
          hint="Without it there are no captions, notes or transcript."
          checked={user.assistant.enabled}
          onChange={(e) => save({ assistant: { ...user.assistant, enabled: e.target.checked } })}
        />
      </div>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
