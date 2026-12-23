import type { UserView } from '@interject/contracts';
import type { ReactNode } from 'react';
import { AppFrame } from '@/components/pages/AppFrame';
import { fromApi } from '@/lib/server';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await fromApi<{ user: UserView | null }>('/auth/me');
  return <AppFrame initial={me?.user ?? null}>{children}</AppFrame>;
}
