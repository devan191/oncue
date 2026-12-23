import type { ExportDocument } from './document.ts';

export function toText(d: ExportDocument): Buffer {
  const out = [d.title, d.when];
  if (d.people) out.push(d.people);
  if (d.summary) out.push('', d.summary);
  for (const s of d.sections) {
    out.push('', s.title.toUpperCase());
    for (const i of s.items) out.push(`${s.kind === 'todo' ? '[ ]' : '-'} ${i.text}${i.note ? ` (${i.note})` : ''}`);
  }
  if (d.transcript) {
    out.push('', 'TRANSCRIPT');
    for (const l of d.transcript) {
      if (l.speaker) out.push('', l.speaker);
      out.push(`${l.time ? `${l.time}  ` : ''}${l.text}${l.note ? ` (${l.note})` : ''}`);
    }
  }
  // Windows line endings: every editor reads them, and Notepad once needed them.
  return Buffer.from(`${out.join('\r\n')}\r\n`, 'utf8');
}
