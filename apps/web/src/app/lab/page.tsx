import type { Metadata } from 'next';
import { Lab } from '@/components/pages/Lab';
import { Brand } from '@/components/ui/Brand';

export const metadata: Metadata = { title: 'How it decides' };

export default function LabPage() {
  return (
    <>
      <header className="bar">
        <Brand />
      </header>
      <main id="main" className="page wide stack">
        <h1>How it decides</h1>
        <p>
          Scripted group conversations, played against the same engine that runs in live calls. It runs in your browser
          and needs no account or API key. The people react to what the agent does.
        </p>
        <Lab />
      </main>
    </>
  );
}
