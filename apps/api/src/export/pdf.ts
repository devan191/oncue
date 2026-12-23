import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { ExportDocument } from './document.ts';

// Both src/export/ and the bundled dist/ sit next to assets/, at different depths.
const up = import.meta.url.includes('/dist/') ? '../assets/fonts/' : '../../assets/fonts/';
const font = (name: string) => fileURLToPath(new URL(`${up}${name}.ttf`, import.meta.url));

const INK = '#1d1d1f';
const SOFT = '#68686e';
const NOVA = '#c2185b';
const LINE = '#dcdce0';
const TIME_WIDTH = 46;

const DEVANAGARI = /[\u0900-\u097f\ua8e0-\ua8ff\u1cd0-\u1cff]/u;
/** What the embedded fonts can draw. The rest is counted and mentioned, not dropped in silence. */
const DRAWABLE =
  /[\t\n\u0020-\u024f\u0259\u02b0-\u052f\u1e00-\u1eff\u2000-\u209f\u20a0-\u20bf\u2100-\u214f\u2190-\u2199\u2200-\u22ff\u25a0-\u25ff]/u;

interface Look {
  size: number;
  color?: string;
  bold?: boolean;
}

export async function toPdf(d: ExportDocument): Promise<Buffer> {
  const pdf = new PDFDocument({
    size: 'A4',
    margins: { top: 64, bottom: 72, left: 64, right: 64 },
    font: font('Inter-Regular'),
    bufferPages: true,
    info: { Title: d.title, Creator: 'OnCue' },
    lang: 'en',
  });
  pdf.registerFont('text', font('Inter-Regular'));
  pdf.registerFont('text-bold', font('Inter-SemiBold'));
  pdf.registerFont('hindi', font('NotoSansDevanagari-Regular'));
  pdf.registerFont('hindi-bold', font('NotoSansDevanagari-SemiBold'));
  const chunks: Buffer[] = [];
  pdf.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });

  const left = pdf.page.margins.left;
  const width = pdf.page.width - left - pdf.page.margins.right;
  const bottom = () => pdf.page.height - pdf.page.margins.bottom;
  const room = (needed: number) => {
    if (pdf.y + needed > bottom()) pdf.addPage();
  };
  let missing = 0;

  /** Splits text by writing system, because no single font covers all of them. */
  const pieces = (text: string) => {
    const out: Array<{ hindi: boolean; text: string }> = [];
    for (const ch of text) {
      let hindi = DEVANAGARI.test(ch);
      // Joiners, spaces and digits stay with whatever they are next to, or shaping breaks.
      if ((/[\s।]/u.test(ch) || ch === '\u200c' || ch === '\u200d') && out.length) hindi = out.at(-1)?.hindi ?? false;
      if (!hindi && !DRAWABLE.test(ch)) {
        if (/\p{L}/u.test(ch)) missing++;
        continue;
      }
      const last = out.at(-1);
      if (last?.hindi === hindi) last.text += ch;
      else out.push({ hindi, text: ch });
    }
    return out;
  };

  type Styled = { text: string } & Look;
  /** One paragraph from differently styled bits. */
  const write = (bits: Styled[], x: number, w: number, gap: number) => {
    const runs = bits.flatMap((b) => pieces(b.text).map((piece) => ({ ...b, ...piece })));
    if (runs.length === 0) return;
    pdf.x = x;
    runs.forEach((r, i) => {
      pdf
        .font(`${r.hindi ? 'hindi' : 'text'}${r.bold ? '-bold' : ''}`)
        .fontSize(r.size)
        .fillColor(r.color ?? INK);
      const options = { width: w, continued: i < runs.length - 1, lineGap: r.size * 0.28 };
      if (i === 0) pdf.text(r.text, x, pdf.y, options);
      else pdf.text(r.text, options);
    });
    pdf.y += gap;
  };

  write([{ text: d.title, size: 23, bold: true }], left, width, 2);
  write([{ text: d.when, size: 10, color: SOFT }], left, width, 0);
  if (d.people) write([{ text: d.people, size: 10, color: SOFT }], left, width, 0);
  if (d.summary) {
    pdf.y += 14;
    write([{ text: d.summary, size: 12.5 }], left, width, 4);
  }

  const heading = (title: string) => {
    room(70);
    pdf.y += 18;
    write([{ text: title, size: 14, bold: true }], left, width, 5);
  };
  for (const s of d.sections) {
    heading(s.title);
    for (const item of s.items) {
      room(30);
      const y = pdf.y;
      if (s.kind === 'todo')
        pdf
          .circle(left + 5, y + 7, 4.2)
          .lineWidth(0.9)
          .strokeColor(SOFT)
          .stroke();
      else
        pdf
          .circle(left + 5, y + 7, 1.7)
          .fillColor(SOFT)
          .fill();
      pdf.y = y;
      write([{ text: item.text, size: 10.5 }], left + 18, width - 18, item.note ? 0 : 5);
      if (item.note) write([{ text: item.note, size: 9, color: SOFT }], left + 18, width - 18, 6);
    }
  }

  if (d.transcript) {
    heading('Transcript');
    const inset = d.transcript.some((l) => l.time) ? TIME_WIDTH : 0;
    for (const l of d.transcript) {
      if (l.speaker) {
        // A name never ends up alone at the foot of a page.
        room(46);
        pdf.y += 7;
        write(
          [{ text: l.speaker, size: 10, bold: true, color: l.isAgent ? NOVA : INK }],
          left + inset,
          width - inset,
          0,
        );
      } else room(18);
      if (l.time) {
        const y = pdf.y;
        pdf
          .font('text')
          .fontSize(8.5)
          .fillColor(SOFT)
          .text(l.time, left, y + 1.6, { lineBreak: false, features: ['tnum'] });
        pdf.y = y;
      }
      const note = l.note ? [{ text: ` (${l.note})`, size: 9, color: SOFT }] : [];
      write([{ text: l.text, size: 10 }, ...note], left + inset, width - inset, 3);
    }
  }
  if (missing > 0) {
    room(40);
    pdf.y += 14;
    const text =
      'Some letters in this meeting are not in this file’s fonts and were left out. The Word file has all of them.';
    write([{ text, size: 9, color: SOFT }], left, width, 0);
  }

  const { start, count } = pdf.bufferedPageRange();
  for (let i = start; i < start + count; i++) {
    pdf.switchToPage(i);
    // Below the margin, where text() would otherwise start a new page.
    pdf.page.margins.bottom = 0;
    const y = pdf.page.height - 44;
    pdf
      .moveTo(left, y - 8)
      .lineTo(left + width, y - 8)
      .lineWidth(0.5)
      .strokeColor(LINE)
      .stroke();
    pdf.font('text').fontSize(8.5).fillColor(SOFT);
    pdf.text(`${i - start + 1} of ${count}`, left, y, { width, align: 'right', lineBreak: false });
  }
  pdf.end();
  return done;
}
