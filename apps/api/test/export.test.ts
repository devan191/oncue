import type { MeetingDetail } from '@interject/contracts';
import { describe, expect, it } from 'vitest';
import { deviceName } from '../src/auth.ts';
import { exportMeeting } from '../src/export/index.ts';

const at = (s: number) => new Date(Date.UTC(2026, 11, 22, 18, 5, s)).toISOString();
const turn = (id: number, speakerName: string, text: string, more = {}) => ({
  id: String(id),
  speakerName,
  isAgent: speakerName === 'Nova',
  text,
  startedAt: at(id * 7),
  interrupted: false,
  viaChat: false,
  ...more,
});
const meeting = {
  title: 'Friday sync: Q1 / plans?',
  createdAt: at(0),
  scheduledFor: null,
  turns: [
    turn(0, 'Priya', 'Nova, when is the demo?'),
    turn(1, 'Nova', 'The demo is on Friday at four.', { interrupted: true }),
    turn(2, 'Arjun', 'ठीक है, हम शुक्रवार को demo करेंगे।'),
    turn(3, 'Arjun', 'Use a < b && c > d \u0007 there 👍', { viaChat: true }),
  ],
  recap: {
    summary: 'The team fixed the date of the demo.',
    decisions: ['The demo stays on Friday.'],
    actionItems: [{ owner: 'Priya', task: 'Book the room', due: 'Thursday' }],
    openQuestions: ['Who is presenting?'],
  },
} as unknown as MeetingDetail;
const all = { notes: true, transcript: true, times: true, timeZone: 'Asia/Calcutta' };

describe('downloads', () => {
  it('writes text on the reader’s own clock', async () => {
    const { body, disposition } = await exportMeeting(meeting, 'txt', all);
    const text = body.toString();
    expect(text).toContain('Tuesday, 22 December 2026');
    expect(text).toContain('23:35');
    expect(text).toContain('[ ] Book the room (Priya, Thursday)');
    expect(text).toContain('0:07  The demo is on Friday at four. (cut off)');
    expect(disposition).toContain('filename="Friday sync Q1 plans.txt"');
  });
  it('leaves out what was not asked for', async () => {
    const text = (await exportMeeting(meeting, 'txt', { ...all, notes: false, times: false })).body.toString();
    expect(text).not.toContain('Book the room');
    expect(text).not.toContain('0:07');
  });
  it('survives a time zone it does not know', async () => {
    expect((await exportMeeting(meeting, 'txt', { ...all, timeZone: 'Mars/Base' })).body.toString()).toContain('UTC');
  });
  it('keeps text from breaking the Word file', async () => {
    const { inflateRawSync } = await import('node:zlib');
    const { body } = await exportMeeting(meeting, 'docx', all);
    // The document is one of several deflated entries; find it by its header.
    const start = body.indexOf('word/document.xml');
    const size = body.readUInt32LE(start - 12);
    const xml = inflateRawSync(body.subarray(start + 17, start + 17 + size)).toString();
    expect(xml).toContain('a &lt; b &amp;&amp; c &gt; d');
    expect(xml).not.toContain('\u0007');
    expect(xml).toContain('शुक्रवार');
  });
  it('starts new pages for a long meeting', async () => {
    const turns = Array.from({ length: 400 }, (_, i) => turn(i, i % 3 ? 'Priya' : 'Nova', 'A sentence. '.repeat(12)));
    const { body } = await exportMeeting({ ...meeting, turns }, 'pdf', all);
    expect(body.toString('latin1').match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(10);
  });
  it('names files even when the title has no usable letters', async () => {
    expect((await exportMeeting({ ...meeting, title: '???' }, 'pdf', all)).disposition).toContain('"Meeting.pdf"');
  });
});

it('recognises common devices', () => {
  const chrome =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36';
  expect(deviceName(chrome)).toBe('Chrome on Windows');
  expect(deviceName(`${chrome} Edg/143.0`)).toBe('Edge on Windows');
  expect(deviceName('')).toBe('Unknown device');
});
