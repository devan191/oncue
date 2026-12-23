import type { MeetingDetail } from '@interject/contracts';
import type { Metadata } from 'next';
import { MeetingView } from '@/components/pages/MeetingView';
import { fromApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Meeting' };

export default async function MeetingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const found = await fromApi<{ meeting: MeetingDetail }>(`/meetings/${encodeURIComponent(id)}`);
  return <MeetingView key={id} id={id} initial={found?.meeting ?? null} />;
}
