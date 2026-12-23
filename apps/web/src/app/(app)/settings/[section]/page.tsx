import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SettingsSection } from '@/components/settings/SettingsSection';
import { isSection } from '@/components/settings/sections';

export const metadata: Metadata = { title: 'Settings' };

export default async function Page({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (!isSection(section)) notFound();
  return <SettingsSection section={section} />;
}
