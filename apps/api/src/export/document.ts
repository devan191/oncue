import type { MeetingDetail } from '@interject/contracts';

export interface Section {
  title: string;
  items: Array<{ text: string; note?: string }>;
  kind: 'list' | 'todo';
}
export interface Line {
  /** Empty when the same person goes on talking. */
  speaker: string;
  isAgent: boolean;
  time: string;
  text: string;
  note: string;
}
/** What a download says, whatever file it ends up in. */
export interface ExportDocument {
  title: string;
  when: string;
  people: string;
  summary: string;
  sections: Section[];
  transcript: Line[] | null;
}

export interface ExportOptions {
  notes: boolean;
  transcript: boolean;
  times: boolean;
  timeZone: string;
}

/** 0:07, 12:30 or 1:02:03. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

function dateLine(m: MeetingDetail, timeZone: string): string {
  const from = new Date(m.turns[0]?.startedAt ?? m.scheduledFor ?? m.createdAt);
  const options = { dateStyle: 'full', timeStyle: 'short' } as const;
  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone }).format(from);
  } catch {
    // A time zone this server does not know.
    return `${new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(from)} UTC`;
  }
}

export function toDocument(m: MeetingDetail, o: ExportOptions): ExportDocument {
  const r = o.notes ? m.recap : null;
  const start = Date.parse(m.turns[0]?.startedAt ?? m.createdAt);
  const sections: Section[] = [
    { title: 'Decided', kind: 'list', items: (r?.decisions ?? []).map((text) => ({ text })) },
    {
      title: 'To do',
      kind: 'todo',
      items: (r?.actionItems ?? []).map((a) => ({ text: a.task, note: a.due ? `${a.owner}, ${a.due}` : a.owner })),
    },
    { title: 'Still open', kind: 'list', items: (r?.openQuestions ?? []).map((text) => ({ text })) },
  ];
  return {
    title: m.title,
    when: dateLine(m, o.timeZone),
    people: [...new Set(m.turns.map((t) => (t.isAgent ? `${t.speakerName} (AI)` : t.speakerName)))].join(', '),
    summary: r?.summary ?? '',
    sections: sections.filter((s) => s.items.length > 0),
    transcript: o.transcript
      ? m.turns.map((t, i) => ({
          speaker: m.turns[i - 1]?.speakerName === t.speakerName ? '' : t.speakerName,
          isAgent: t.isAgent,
          time: o.times ? clock(Date.parse(t.startedAt) - start) : '',
          text: t.text,
          note: [t.viaChat && 'in the chat', t.interrupted && 'cut off'].filter(Boolean).join(', '),
        }))
      : null,
  };
}
