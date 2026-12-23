import type { ExportFormat, MeetingDetail } from '@interject/contracts';
import { type ExportOptions, toDocument } from './document.ts';
import { toDocx } from './docx.ts';
import { toPdf } from './pdf.ts';
import { toText } from './text.ts';

const TYPE: Record<ExportFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain; charset=utf-8',
};

export async function exportMeeting(m: MeetingDetail, format: ExportFormat, options: ExportOptions) {
  const document = toDocument(m, options);
  const body = format === 'pdf' ? await toPdf(document) : format === 'docx' ? toDocx(document) : toText(document);
  // What Windows, macOS and Linux all accept in a file name.
  const name = `${
    m.title
      .replace(/[^\p{L}\p{M}\p{N} _-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'Meeting'
  }.${format}`;
  return {
    body,
    type: TYPE[format],
    disposition: `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
  };
}
