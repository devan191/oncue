import type { Metadata } from 'next';
import { Call } from '@/components/call/Call';

export const metadata: Metadata = { title: 'Call', robots: { index: false } };

export default async function CallPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <Call code={code} />;
}
