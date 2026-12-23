'use client';

import type { UserView } from '@interject/contracts';
import { createContext, type ReactNode, use } from 'react';
import { ApiFailure, api } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { AppBar } from './AppBar';

const Signed = createContext<{ user: UserView; reload: () => Promise<void>; show: (user: UserView) => void } | null>(
  null,
);

/** The signed-in person, anywhere inside the frame. */
export function useUser() {
  const signed = use(Signed);
  if (!signed) throw new Error('useUser needs an AppFrame around it');
  return signed;
}

async function requireUser() {
  const user = await api.me();
  if (!user) throw new ApiFailure(401, 'unauthorized', '');
  return user;
}

/** What stays put on every page of the app. Only what is inside changes, so nothing flashes on the way. */
export function AppFrame({ initial, children }: { initial: UserView | null; children: ReactNode }) {
  const { data: user, error, reload, show } = useLoad(requireUser, { key: 'me', initial });
  return (
    <>
      <AppBar user={user} />
      {user ? (
        <Signed value={{ user, reload, show }}>{children}</Signed>
      ) : (
        error && (
          <main id="main" className="page">
            <div className="message">
              <h1>{error.message}</h1>
              <button type="button" className="btn" onClick={() => void reload()}>
                Try again
              </button>
            </div>
          </main>
        )
      )}
    </>
  );
}
