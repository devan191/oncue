import { describe, expect, it } from 'vitest';
import {
  completeness,
  DEFAULT_TIMING,
  extractWatchTerms,
  isBackchannel,
  isBareStopPhrase,
  isOpenQuestion,
  isQuestion,
  isStopPhrase,
  requiredSilence,
  SalienceGate,
  type Turn,
  updatePause,
  withoutNames,
} from '../src/index.ts';

describe('classifiers', () => {
  it('tells encouragement from speech', () => {
    for (const t of ['mm-hmm', 'Yeah.', 'yeah, right', 'got it', 'Makes sense.', 'theek hai'])
      expect(isBackchannel(t), t).toBe(true);
    for (const t of ['yeah but the date is wrong', 'no', 'what about Friday', ''])
      expect(isBackchannel(t), t).toBe(false);
  });
  it('tells "hold on" from "wait, is it Friday?"', () => {
    expect(isStopPhrase('hold on')).toBe(true);
    expect(isBareStopPhrase('hold on a second')).toBe(true);
    expect(isStopPhrase('Wait, is design one of them?')).toBe(true);
    expect(isBareStopPhrase('Wait, is design one of them?')).toBe(false);
    expect(isStopPhrase('we should stop paying for that service because nobody uses it')).toBe(false);
  });
  it('judges thanks without the name', () => expect(isBackchannel(withoutNames('Thanks Nova.', ['Nova']))).toBe(true));
  it('finds questions with or without punctuation', () => {
    expect(isQuestion('when is the demo')).toBe(true);
    expect(isQuestion('next demo kab hai')).toBe(true);
    expect(isQuestion('the demo is on Friday')).toBe(false);
    expect(isOpenQuestion('Does anybody remember the version?')).toBe(true);
    expect(isOpenQuestion('Are you free later?')).toBe(false);
  });
  it('hears unfinished sentences, even when the transcriber adds a full stop', () => {
    expect(completeness('I was thinking that we')).toBe('incomplete');
    expect(completeness('We could do it and.')).toBe('incomplete');
    expect(completeness('We could do it on Friday.')).toBe('complete');
  });
});

describe('requiredSilence', () => {
  const ctx = { typicalPause: null, agentNames: ['Nova'] };
  const ms = (text: string, typicalPause: number | null = null) =>
    requiredSilence(text, { ...ctx, typicalPause }, DEFAULT_TIMING);
  it('waits less after a finished question than mid-thought', () => {
    expect(ms('When is the demo?')).toBeLessThan(ms('The demo is on Friday'));
    expect(ms('The demo is on Friday')).toBeLessThan(ms('The demo is on'));
  });
  it('waits for the request after a bare name', () =>
    expect(ms('Nova?')).toBeGreaterThan(ms('Nova, when is it?') + 400));
  it('gives slow speakers more time', () => {
    const pause = [900, 1000, 1100].reduce<number | null>(updatePause, null);
    expect(ms('The demo is on Friday.', pause)).toBeGreaterThan(ms('The demo is on Friday.') + 250);
  });
  it('stays inside its limits', () => {
    expect(ms('so and', 1500)).toBeLessThanOrEqual(DEFAULT_TIMING.maxEndpoint);
    expect(ms('Done?', 0)).toBeGreaterThanOrEqual(DEFAULT_TIMING.minEndpoint);
  });
});

describe('SalienceGate', () => {
  const turn = (text: string): Turn => ({
    id: 't',
    speaker: 's',
    text,
    startedAt: 0,
    endedAt: 0,
    addressee: { target: { kind: 'unknown' }, agentProbability: 0, signals: [] },
  });
  const terms = extractWatchTerms('Launch moved to Monday by Legal. Press release must wait. Launch owner is Kabir.');
  it('passes turns that touch the brief and drops small talk', () => {
    const gate = new SalienceGate({ watchTerms: terms, minIntervalMs: 20_000, threshold: 0.5 });
    expect(gate.admit(turn('How was everybody’s weekend?'), 0)).toBe(false);
    expect(gate.admit(turn('We announce the launch on Friday with a press release.'), 1000)).toBe(true);
    expect(gate.admit(turn('We announce the launch on Friday with a press release.'), 5000)).toBe(false);
    expect(gate.admit(turn('We announce the launch on Friday with a press release.'), 22_000)).toBe(true);
  });
});
