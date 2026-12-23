import type { UserView } from '@interject/contracts';
import { FloorController, makeConfig } from '@interject/engine';
import { DEV_SCENARIOS, type Scenario, simulate } from '@interject/engine/sim';
import type { Metadata } from 'next';
import Link from 'next/link';
import { AppBar } from '@/components/pages/AppBar';
import { HeroCall, type HeroRun } from '@/components/pages/HeroCall';
import { JoinWithCode } from '@/components/pages/JoinWithCode';
import { Brand } from '@/components/ui/Brand';
import { fromApi } from '@/lib/server';

export const metadata: Metadata = { title: { absolute: 'OnCue: meetings with an AI that knows when to talk' } };

/** Done here, once, so that visitors download the conversation and not the engine that decides it. */
const HERO = ((): HeroRun => {
  const s = DEV_SCENARIOS.find((x) => x.id === 'standup-delegate') as Scenario;
  const { durationMs, segments, states, replies } = simulate(s, new FloorController(makeConfig(s.agent)), { seed: 4 });
  return {
    durationMs,
    segments,
    states,
    people: s.participants.map(({ id, name }) => ({ id, name })),
    // Open just before Nova is asked something, not on the small talk.
    from: Math.max(0, (replies[0]?.start ?? 0) - 5200),
  };
})();

export default async function Home() {
  // Asked here and not in the browser, so nobody sees "Sign in" turn into their own picture. Visitors cost no question.
  const me = await fromApi<{ user: UserView | null }>('/auth/me');
  return (
    <>
      {me?.user ? (
        <AppBar user={me.user} />
      ) : (
        <header className="bar">
          <Brand />
          <Link href="/meetings" className="btn">
            Sign in
          </Link>
        </header>
      )}
      <main id="main">
        <section className="hero">
          <h1>Group calls with an AI that knows when to talk</h1>
          <p>
            Nova joins your meeting like anyone else. It answers when it’s asked, stops when it’s interrupted, and goes
            to standup for you when you can’t.
          </p>
          <div className="row hero-actions">
            <Link href="/meetings?new" className="btn primary large">
              Start a meeting
            </Link>
            <JoinWithCode />
          </div>
        </section>
        <HeroCall result={HERO} />
        <section className="points">
          <div>
            <h2>It can tell who you mean</h2>
            <p>
              “Nova said that yesterday” is about Nova. “Nova, what did you say?” is for Nova. Only the second one gets
              an answer.
            </p>
          </div>
          <div>
            <h2>It lets people finish</h2>
            <p>
              Talk over it and it lowers its voice, then stops. If that was only an “mm-hmm”, it carries on. If nobody
              leaves a gap, it raises its hand.
            </p>
          </div>
          <div>
            <h2>It speaks for you, not as you</h2>
            <p>
              Your stand-in says it’s an AI, answers from the brief you wrote, makes no promises, and brings back the
              questions it couldn’t answer.
            </p>
          </div>
        </section>
      </main>
      <footer className="foot">
        <span>OnCue</span>
        <Link href="/lab">See how it decides</Link>
      </footer>
    </>
  );
}
