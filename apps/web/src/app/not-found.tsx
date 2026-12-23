import Link from 'next/link';
import { Brand } from '@/components/ui/Brand';

export default function NotFound() {
  return (
    <>
      <header className="bar">
        <Brand />
      </header>
      <main id="main" className="page stack">
        <h1>There is nothing here</h1>
        <p>
          The link may be old or mistyped. <Link href="/">Go to the start page</Link>.
        </p>
      </main>
    </>
  );
}
