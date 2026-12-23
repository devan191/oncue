import { describe, expect, it } from 'vitest';
import { type AddressContext, DEFAULT_TIMING, detectAddressee, nameUse } from '../src/index.ts';

const others = [
  { id: 'priya', name: 'Priya' },
  { id: 'arjun', name: 'Arjun' },
  { id: 'meera', name: 'Meera' },
];
const ctx = (over: Partial<AddressContext> = {}): AddressContext => ({
  speaker: 'priya',
  others,
  msSinceAgentSpoke: null,
  agentLastSpokeTo: [],
  agentAskedQuestion: false,
  interruptedAgent: false,
  othersSpokeSince: false,
  ...over,
});
const config = { agentName: 'Nova', aliases: ['Dhruv'], timing: DEFAULT_TIMING };
const target = (text: string, over?: Partial<AddressContext>) => detectAddressee(text, ctx(over), config).target;

describe('nameUse', () => {
  it.each([
    ['Nova, when is the demo?', 'vocative'],
    ['Hey Nova can you check', 'vocative'],
    ['What do you think, Nova?', 'vocative'],
    ['What do you think Nova?', 'vocative'],
    ['Okay, thanks. Nova, next one.', 'vocative'],
    ['Accha Nova, next demo kab hai?', 'vocative'],
    ['Nova is it ready', 'vocative'],
    ["Let's ask Nova about it.", 'relayed'],
    ['Nova said it would take two days.', 'mentioned'],
    ['I asked Nova yesterday.', 'mentioned'],
    ['We talked to Nova about that.', 'mentioned'],
    ["Nova's estimate was off.", 'mentioned'],
    ['I never moved it over.', null],
    ['No, now is fine.', null],
  ])('%s → %s', (text, use) => {
    expect(nameUse(text, ['Nova'])).toBe(use);
  });

  it('tolerates a one-letter transcription slip', () => {
    expect(nameUse('Atlus, what time is it?', ['Atlas'])).toBe('vocative');
    expect(nameUse('At last, good news.', ['Atlas'])).toBe(null);
  });
});

describe('detectAddressee', () => {
  it('answers to the name of the person it represents', () => {
    expect(target("Dhruv, what's your update?")).toEqual({ kind: 'agent' });
  });
  it('leaves questions to the person who was named', () => {
    expect(target('Arjun, can you take this one?')).toEqual({ kind: 'participant', id: 'arjun' });
  });
  it('recognises a question to the room', () => {
    expect(target('Does anyone know when the review is?')).toEqual({ kind: 'room' });
  });
  it('keeps following the person it just answered', () => {
    const after = { msSinceAgentSpoke: 800, agentLastSpokeTo: ['priya'] };
    expect(target('And can we extend it?', after)).toEqual({ kind: 'agent' });
    expect(target('And can we extend it?', { ...after, msSinceAgentSpoke: 9500 }).kind).not.toBe('agent');
    expect(target('Arjun, can we extend it?', after)).toEqual({ kind: 'participant', id: 'arjun' });
  });
  it('treats a bare answer as its own only if it asked the question', () => {
    const base = { msSinceAgentSpoke: 800, agentLastSpokeTo: ['priya'] };
    expect(target('The second one.', { ...base, agentAskedQuestion: true })).toEqual({ kind: 'agent' });
    expect(target('The second one.', base).kind).toBe('unknown');
  });
  it('answers everything when only one person is in the call', () => {
    const alone = { others: [{ id: 'priya', name: 'Priya' }] };
    expect(target('What is the status of the release?', alone)).toEqual({ kind: 'agent' });
  });
  it('can always explain itself', () => {
    for (const text of ['Nova, hi there', 'hmm', 'Arjun, go ahead', 'We should ship it']) {
      expect(detectAddressee(text, ctx(), config).signals.length).toBeGreaterThan(0);
    }
  });
});
