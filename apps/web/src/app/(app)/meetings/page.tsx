import type { MeetingSummary } from '@interject/contracts';
import type { Metadata } from 'next';
import { Dashboard } from '@/components/pages/Dashboard';
import { fromApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Meetings' };

export default async function MeetingsPage() {
  const found = await fromApi<{ meetings: MeetingSummary[] }>('/meetings');
  return <Dashboard initial={found?.meetings ?? null} />;
}
