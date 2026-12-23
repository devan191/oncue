export const SECTIONS = [
  'profile',
  'general',
  'video',
  'audio',
  'meetings',
  'assistant',
  'voice',
  'shortcuts',
  'account',
] as const;
export type Section = (typeof SECTIONS)[number];
export const isSection = (s: string): s is Section => (SECTIONS as readonly string[]).includes(s);
