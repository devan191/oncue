import { describe, expect, it } from 'vitest';
import { listenFor, properNames } from '../src/session/vocabulary.ts';
import { settings } from './helpers.ts';

describe('what to listen for', () => {
  it('finds names in ordinary text, and leaves ordinary words alone', () => {
    const text =
      'The demo is on Friday. We moved to LiveKit with Priya Sharma, and the Q3 budget goes through API v2. Ask Kabir about GPT-5.';
    expect(properNames(text).sort()).toEqual(['API', 'GPT-5', 'Kabir', 'LiveKit', 'Priya Sharma', 'Q3', 'v2'].sort());
  });
  it('puts people and the own word list first, each once', () => {
    const { keyterms, context } = listenFor(
      settings({ vocabulary: ['Kubernetes', 'nova', 'x'], brief: { context: 'We ship Zephyr with Kabir.' } }),
      'Sprint planning',
      ['Priya'],
    );
    expect(keyterms).toEqual(['Nova', 'Priya', 'Kubernetes', 'Zephyr', 'Kabir']);
    expect(context).toBe(
      'A work video call called "Sprint planning". In the call are Priya and an AI assistant named Nova. They may talk about this: We ship Zephyr with Kabir.',
    );
  });
});
