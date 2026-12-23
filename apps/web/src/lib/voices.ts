/** Text colour for a person, kept for the whole call. Nova always has its own. */
export const voiceColor = (slot: number, isAgent = false) => (isAgent ? 'var(--nova)' : `var(--v${(slot % 6) + 1})`);

export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

export const time = (at: string | number | Date) =>
  new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** "Today", "Tomorrow", "Yesterday" or "Fri 9 Jan". */
export function day(at: string | number | Date): string {
  const d = new Date(at);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(d) - midnight(new Date())) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  const year = d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' as const };
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...year });
}
