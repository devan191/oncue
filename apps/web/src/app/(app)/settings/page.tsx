import type { Metadata } from 'next';
import { SettingsSection } from '@/components/settings/SettingsSection';

export const metadata: Metadata = { title: 'Settings' };

export default function Page() {
  return <SettingsSection section="profile" />;
}
