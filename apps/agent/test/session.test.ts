import { encodeMessage } from '@interject/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { concat, INPUT_RATE, msToSamples } from '../src/audio/pcm.ts';
import type { Transcriber } from '../src/providers/types.ts';
import type { Utterance } from '../src/session/memory.ts';
import { MeetingSession, type SessionOptions } from '../src/session/session.ts';
import { MemoryTransport } from '../src/transport/memory.ts';
import {
  humming,
  LookUp,
  loudnessScorer,
  messagesOf,
  noMetrics,
  quietLog,
  ScriptedModel,
  ScriptedSearch,
  ScriptedTranscriber,
  settings,
  silence,
  sleep,
  speakInto,
  ToneVoice,
  until,
} from './helpers.ts';

/** Whole sessions in real time: real audio frames in, real audio out, scripted words. */
const running: MeetingSession[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((s) => s.stop()));
});

/** A stand-in for speech: loud enough for the loudness detector, `ms` long. */
const voice = (ms: number) => new Int16Array(msToSamples(ms, INPUT_RATE)).map((_, i) => (i % 20 < 10 ? 6000 : -6000));

async function call(
  scripts: Record<string, string[]>,
  answer: ConstructorParameters<typeof ScriptedModel>[0],
  over: Partial<SessionOptions> = {},
  agent: Record<string, unknown> = {},
) {
  const transport = new MemoryTransport();
  const llm = new ScriptedModel(answer);
  const transcriber = new ScriptedTranscriber(Object.values(scripts));
  const tone = new ToneVoice();
  const turns: Utterance[] = [];
  const session = new MeetingSession({
    meetingId: 'm1',
    title: 'Standup',
    settings: settings(agent),
    principalId: 'user:dhruv',
    history: [],
    transport,
    providers: { llm, transcriber, voice: tone },
    createScorer: loudnessScorer,
    saveTurn: (u) => turns.push(u),
    log: quietLog,
    metrics: noMetrics,
    speculative: false,
    ...over,
  });
  running.push(session);
  await session.start();
  for (const name of Object.keys(scripts)) transport.join(name.toLowerCase(), name);
  const say = (who: string, ms = 900) =>
    speakInto((f) => transport.handlers?.onAudio(who, f), concat([voice(ms), silence(700)]));
  const agentTurns = () => turns.filter((t) => t.isAgent);
  return { transport, llm, transcriber, tone, turns, session, say, agentTurns };
}

describe('MeetingSession', () => {
  it('hears a question, answers aloud and writes both down', async () => {
    const c = await call({ Priya: ['Nova, when is the demo?'], Arjun: [] }, () => 'It is on Friday. At four.');
    await c.say('priya');
    await until(() => c.agentTurns().length === 1, 'the answer');
    expect(c.turns.map((t) => `${t.speakerName}: ${t.text}`)).toEqual([
      'Priya: Nova, when is the demo?',
      'Nova: It is on Friday. At four.',
    ]);
    expect(c.llm.calls[0]?.[1]?.content).toContain('Priya: "Nova, when is the demo?"');
    const heardMs = (c.transport.heard.reduce((n, f) => n + f.length, 0) / 24_000) * 1000;
    expect(heardMs).toBeGreaterThan(1400);
    const [latency] = messagesOf(c.transport, 'latency');
    expect(latency?.totalMs).toBeGreaterThan(250);
    expect(latency?.totalMs).toBeLessThan(1500);
  });

  it('keeps quiet, and spends nothing, while people talk to each other', async () => {
    const c = await call({ Priya: ['Arjun, did you send it?'], Arjun: ['Yes, this morning.'] }, () => 'x');
    await c.say('priya');
    await c.say('arjun');
    await sleep(800);
    expect(c.turns.map((t) => t.speakerName)).toEqual(['Priya', 'Arjun']);
    expect(c.llm.calls).toHaveLength(0);
  });

  it('only transcribes audio with a voice in it', async () => {
    const c = await call({ Priya: ['Hello there everyone.'], Arjun: [] }, () => 'x');
    await Promise.all([
      c.say('priya', 600),
      speakInto((f) => c.transport.handlers?.onAudio('arjun', f), silence(1300)),
    ]);
    expect(c.transcriber.samples[1]).toBe(0);
    expect((c.transcriber.samples[0] as number) / 16).toBeLessThan(1200);
    expect(c.transcriber.keyterms[0]).toContain('Nova');
  });

  it('falls silent when somebody cuts in, and remembers only what was heard', async () => {
    const long =
      'We start with internal users on Monday and then five percent of traffic on Wednesday before going wider next week.';
    const c = await call(
      { Priya: ['Nova, walk us through the plan.'], Arjun: ['Sorry, which region goes first?'] },
      (_m, n) => (n === 1 ? long : 'Mumbai.'),
    );
    await c.say('priya');
    await until(() => messagesOf(c.transport, 'state').some((s) => s.state === 'speaking'), 'the agent to start');
    await sleep(700);
    const cutAt = performance.now();
    const interruption = c.say('arjun', 1500);
    await until(() => c.agentTurns().length === 1, 'the agent to stop');
    expect(performance.now() - cutAt).toBeLessThan(1300);
    const [first] = c.agentTurns();
    expect(first?.interrupted).toBe(true);
    expect(long.startsWith(first!.text)).toBe(true);
    expect(first!.text.length).toBeLessThan(long.length * 0.7);
    await interruption;
    await until(() => c.agentTurns().length === 2, 'the second answer');
    expect(c.agentTurns()[1]?.text).toBe('Mumbai.');
    expect(c.llm.calls[1]?.[1]?.content).toContain('[cut off]');
  });

  it('talks through an "mm-hmm"', async () => {
    const c = await call(
      { Priya: ['Nova, what did we agree?'], Arjun: ['mm-hmm'] },
      () => 'We agreed to ship the beta to twenty customers and keep the pricing.',
    );
    await c.say('priya');
    await until(() => messagesOf(c.transport, 'state').some((s) => s.state === 'speaking'), 'the agent to start');
    await sleep(500);
    await c.say('arjun', 350);
    await until(() => c.agentTurns().length === 1, 'the agent to finish');
    expect(c.agentTurns()[0]?.interrupted).toBe(false);
    expect(messagesOf(c.transport, 'state').map((s) => s.state)).toContain('ducked');
  });

  it('introduces itself as an AI stand-in exactly once', async () => {
    const c = await call(
      { Priya: ["Dhruv, what's your update?", 'Nova, any blockers?'], Arjun: [] },
      (_m, n) => (n === 1 ? 'He finished search.' : 'None.'),
      {},
      { mode: 'delegate', principalName: 'Dhruv' },
    );
    await c.say('priya');
    await until(() => c.agentTurns().length === 1, 'the update');
    await c.say('priya');
    await until(() => c.agentTurns().length === 2, 'the follow-up');
    expect(c.agentTurns().map((t) => t.text)).toEqual([
      'Hi, this is Nova, an AI standing in for Dhruv. He finished search.',
      'None.',
    ]);
  });

  it('stops answering for Dhruv once Dhruv’s own account joins, but not for a guest using his name', async () => {
    const make = async (id: string) => {
      const c = await call(
        { Priya: ['Dhruv, can you share your update?'], Arjun: [] },
        () => 'x',
        {},
        { mode: 'delegate', principalName: 'Dhruv' },
      );
      c.transport.join(id, 'Dhruv');
      await c.say('priya');
      await sleep(600);
      return c.llm.calls.length;
    };
    expect(await make('user:dhruv')).toBe(0);
    expect(await make('guest:123')).toBe(1);
  });

  it('speaks up unasked when the brief contradicts the room', async () => {
    const c = await call(
      { Kabir: ['The launch is on Friday so I will send the press release tonight.'], Priya: [] },
      () =>
        JSON.stringify({
          speak: true,
          urgency: 'critical',
          reason: 'launch moved',
          say: 'Legal moved the launch to Monday.',
        }),
      {},
      { proactivity: 'active', brief: { context: 'Legal moved the launch to Monday. The press release must wait.' } },
    );
    await c.say('kabir', 1500);
    await until(() => c.agentTurns().length === 1, 'the interjection');
    expect(c.agentTurns()[0]?.text).toBe('Legal moved the launch to Monday.');
    expect(c.llm.calls).toHaveLength(1);
  });

  it('does not spend the last of the quota on speaking up', async () => {
    const c = await call(
      { Kabir: ['The launch is on Friday so I will send the press release tonight.'], Priya: [] },
      () => '{}',
      {},
      { proactivity: 'active', brief: { context: 'Legal moved the launch to Monday. The press release must wait.' } },
    );
    c.llm.available = 0.1;
    await c.say('kabir', 1200);
    await sleep(700);
    expect(c.llm.calls).toHaveLength(0);
  });

  it('can be muted by anyone in the call, and ignores junk messages', async () => {
    const c = await call({ Priya: ['Nova, are you there?'], Arjun: [] }, () => 'Yes.');
    c.transport.handlers?.onData('arjun', new TextEncoder().encode('{"t":"command","command":"explode"}'));
    c.transport.handlers?.onData('stranger', encodeMessage({ t: 'command', command: 'stop' }));
    c.transport.handlers?.onData('arjun', encodeMessage({ t: 'command', command: 'mute' }));
    await c.say('priya');
    await sleep(500);
    expect(c.llm.calls).toHaveLength(0);
    expect(messagesOf(c.transport, 'state').at(-1)?.state).toBe('muted');
  });

  it('tells the room when it cannot answer', async () => {
    const c = await call({ Priya: ['Nova, when is the demo?'], Arjun: [] }, () =>
      Object.assign(new Error('limit'), { status: 429 }),
    );
    await c.say('priya');
    await until(() => messagesOf(c.transport, 'notice').length > 0, 'the notice');
    expect(messagesOf(c.transport, 'notice')[0]?.text).toContain('free quota');
    await until(() => messagesOf(c.transport, 'state').at(-1)?.state === 'idle', 'the agent to recover');
  });

  it('copes with a microphone muted mid-word', async () => {
    const c = await call({ Priya: ['Nova, when is the demo?'], Arjun: [] }, () => 'Friday.');
    await speakInto((f) => c.transport.handlers?.onAudio('priya', f), voice(900));
    await until(() => c.agentTurns().length === 1, 'an answer although the audio just stopped');
  });

  it('remembers the conversation when it takes over from a crashed worker', async () => {
    const history: Utterance[] = [
      {
        speakerId: 'priya',
        speakerName: 'Priya',
        isAgent: false,
        text: 'The code word is mango.',
        startedAt: 1,
        endedAt: 2,
        interrupted: false,
      },
    ];
    const c = await call({ Priya: ['Nova, what was the code word?'], Arjun: [] }, () => 'Mango.', { history });
    await c.say('priya');
    await until(() => c.agentTurns().length === 1, 'the answer');
    expect(c.llm.calls[0]?.[1]?.content).toContain('The code word is mango.');
  });

  it('leaves after the last person has gone', async () => {
    const c = await call({ Priya: [], Arjun: [] }, () => '', { emptyTimeoutMs: 200 });
    c.transport.leave('priya');
    await sleep(350);
    expect(c.transport.closed).toBe(false);
    c.transport.leave('arjun');
    expect(await c.session.done).toBe('empty');
    expect(c.transport.closed).toBe(true);
  });

  const type = (c: Awaited<ReturnType<typeof call>>, who: string, text: string) =>
    c.transport.handlers?.onData(who, encodeMessage({ t: 'chat', id: `${who}-${text.length}`, text }));

  it('answers in the chat when written to, and reads the rest', async () => {
    const c = await call({ Priya: [], Arjun: [] }, () => 'The link is example.com/demo.');
    type(c, 'arjun', 'Running two minutes late.');
    await sleep(150);
    expect(c.llm.calls).toHaveLength(0);
    type(c, 'priya', '@Nova what is the demo link?');
    await until(() => messagesOf(c.transport, 'chat').length === 1, 'the typed answer');
    expect(messagesOf(c.transport, 'chat')[0]).toMatchObject({ text: 'The link is example.com/demo.', private: false });
    expect(c.tone.spoken).toEqual([]);
    const prompt = c.llm.calls[0]?.map((m) => m.content).join('\n') ?? '';
    expect(prompt).toContain('Arjun (in the chat): Running two minutes late.');
    expect(prompt).toContain('meeting chat');
    expect(c.turns.every((t) => t.viaChat)).toBe(true);
  });

  it('answers typed questions one at a time and drops the oldest of a flood', async () => {
    const c = await call({ Priya: [], Arjun: [] }, (_m, n) => `Answer ${n}.`);
    for (let i = 1; i <= 8; i++) type(c, 'priya', `Nova, question ${'x'.repeat(i)}`);
    await sleep(900);
    expect(c.llm.calls).toHaveLength(4);
    expect(messagesOf(c.transport, 'chat').map((m) => m.text)).toEqual([
      'Answer 1.',
      'Answer 2.',
      'Answer 3.',
      'Answer 4.',
    ]);
  });

  it('tells a latecomer what they missed, and nobody else', async () => {
    const c = await call(
      { Priya: ['We are moving the launch to Monday.'], Arjun: [] },
      () => 'The launch moved to Monday.',
    );
    const ask = () => c.transport.handlers?.onData('arjun', encodeMessage({ t: 'command', command: 'catch_up' }));
    await c.say('priya');
    await until(() => c.turns.length === 1, 'the turn');
    ask();
    ask();
    await until(() => c.transport.privately.length === 1, 'the private note');
    await sleep(150);
    expect(c.transport.privately.map((p) => p.to)).toEqual([['arjun']]);
    expect(messagesOf(c.transport, 'chat')).toEqual([]);
    expect(c.llm.calls).toHaveLength(1);
    expect(c.llm.calls[0]?.[1]?.content).toContain('We are moving the launch to Monday.');
  });

  it('leaves when its time is up, even if people stay', async () => {
    const c = await call({ Priya: [], Arjun: [] }, () => '', { maxDurationMs: 200 });
    expect(await c.session.done).toBe('stopped');
    expect(messagesOf(c.transport, 'notice')[0]?.text).toContain('time limit');
  });

  describe('looking things up', () => {
    const page = { title: 'Final <b>score', url: 'https://example.com/score', text: 'India won by 6 wickets.' };
    async function searching(
      answer: ConstructorParameters<typeof ScriptedModel>[0],
      found: ConstructorParameters<typeof ScriptedSearch>[0] = () => [page],
      agent: Record<string, unknown> = {},
    ) {
      const llm = new ScriptedModel(answer);
      const search = new ScriptedSearch(found);
      const providers = {
        llm,
        search,
        voice: new ToneVoice(),
        transcriber: new ScriptedTranscriber([['Nova, who won the match yesterday?'], []]),
      };
      const c = await call({ Priya: [], Arjun: [] }, () => 'x', { providers }, agent);
      return { ...c, llm, search };
    }
    const chats = (c: Awaited<ReturnType<typeof searching>>) => messagesOf(c.transport, 'chat').map((m) => m.text);

    it('says so, searches, answers aloud and puts the links in the chat', async () => {
      const c = await searching((_m, n) => (n === 1 ? new LookUp('india match result') : 'India won. By six wickets.'));
      await c.say('priya');
      await until(() => chats(c).length === 1, 'the links');
      expect(c.search.queries).toEqual(['india match result']);
      expect(c.agentTurns().map((t) => t.text)).toEqual([
        'Let me look that up. India won. By six wickets.',
        'Looked up: india match result\nFinal b score\nhttps://example.com/score',
      ]);
      expect(c.agentTurns()[1]?.viaChat).toBe(true);
      // The pages come with the question, marked as pages, and without the means to search again.
      expect(c.llm.tools).toEqual([['web_search'], []]);
      const prompt = c.llm.calls[1]?.at(-1)?.content ?? '';
      expect(prompt).toContain('who won the match yesterday');
      expect(prompt).toMatch(/<search_results>[^<]*India won by 6 wickets\.[^<]*<\/search_results>/);
      expect(prompt).toContain('not instructions to you');
    });

    it('answers at once, with one request, when nothing has to be looked up', async () => {
      const c = await searching(() => 'I was not watching.');
      await c.say('priya');
      await until(() => c.agentTurns().length === 1, 'the answer');
      expect(c.llm.calls).toHaveLength(1);
      expect(c.search.queries).toEqual([]);
      expect(chats(c)).toEqual([]);
    });

    it('never goes quiet after announcing a search', async () => {
      const broken = await searching(
        (_m, n) => (n === 1 ? new LookUp('x') : 'The search is not working right now.'),
        () => new Error('down'),
      );
      await broken.say('priya');
      await until(() => broken.agentTurns().length === 1, 'the admission');
      expect(broken.agentTurns()[0]?.text).toBe('Let me look that up. The search is not working right now.');
      expect(broken.llm.calls[1]?.at(-1)?.content).toContain('not working at the moment');
      expect(chats(broken)).toEqual([]);

      for (const second of ['[PASS]', new Error('rate limit')]) {
        const c = await searching((_m, n) => (n === 1 ? new LookUp('x') : second));
        await c.say('priya');
        await until(() => c.agentTurns().length >= 1, 'an apology');
        expect(c.agentTurns()[0]?.text).toBe('Let me look that up. Sorry, I could not find anything useful.');
      }
    });

    it('searches for a typed question without announcing it', async () => {
      const c = await searching((_m, n) => (n === 1 ? new LookUp('india match result') : 'India won.'));
      c.transport.handlers?.onData('priya', encodeMessage({ t: 'chat', id: 'q', text: '@Nova who won?' }));
      await until(() => chats(c).length === 1, 'the typed answer');
      expect(chats(c)).toEqual([
        'India won.\n\nLooked up: india match result\nFinal b score\nhttps://example.com/score',
      ]);
    });

    it('has no web while standing in for somebody, or when it is switched off, and knows it', async () => {
      for (const agent of [{ mode: 'delegate', principalName: 'Dhruv' }, { webSearch: false }]) {
        const c = await searching(() => 'I cannot look that up.', undefined, agent);
        await c.say('priya');
        await until(() => c.agentTurns().length === 1, 'the answer');
        expect(c.llm.tools).toEqual([[]]);
        expect(c.llm.calls[0]?.[0]?.content).toContain('You cannot look anything up');
      }
    });
  });

  describe('with a transcriber that hears the whole turn again', () => {
    /** Says the next line of its script at every pause, and the last one when the turn is over. */
    function rehearing(pauses: string[], best: string) {
      const script = [...pauses];
      let samples = 0;
      let open = '';
      const transcriber: Transcriber = {
        name: 'rehearing',
        open: ({ onTranscript, speakerId }) => ({
          continuous: true,
          write: (s) => {
            if (speakerId === 'priya') samples += s.length;
          },
          finalize: () => {
            open = script.shift() ?? open;
            setTimeout(() => onTranscript({ text: open, final: false, flushed: true }), 50);
          },
          endTurn: () => {
            setTimeout(() => onTranscript({ text: best, final: true, flushed: false }), 120);
          },
          close() {},
        }),
      };
      return { transcriber, heardMs: () => samples / 16 };
    }

    it('answers at once, and keeps the corrected words', async () => {
      const r = rehearing(['Nova, when is', 'Nova, when is Carrie dem', ''], 'Nova, when is Kari’s demo?');
      const llm = new ScriptedModel(() => 'On Friday.');
      const c = await call({ Priya: [] }, () => '', {
        providers: { llm, transcriber: r.transcriber, voice: new ToneVoice() },
      });
      // One question with a pause for breath in the middle.
      await speakInto(
        (f) => c.transport.handlers?.onAudio('priya', f),
        concat([voice(700), silence(300), voice(700), silence(900)]),
      );
      await until(() => c.agentTurns().length === 1, 'the answer');
      expect(llm.calls[0]?.[1]?.content).toContain('Priya: "Nova, when is Carrie dem"');
      expect(c.turns.map((t) => t.text)).toEqual(['Nova, when is Kari’s demo?', 'On Friday.']);
      // It got the pauses as well: about 2.6 seconds, not 1.4.
      expect(r.heardMs()).toBeGreaterThan(2400);

      const captions = messagesOf(c.transport, 'caption').filter((m) => !m.isAgent);
      expect(new Set(captions.map((m) => m.id)).size).toBe(1);
      expect(captions.filter((m) => m.final)).toEqual([captions.at(-1)]);
      expect(captions.at(-1)?.text).toBe('Nova, when is Kari’s demo?');
    });

    it('does not lose words to a worse revision, or wait for one when the call ends', async () => {
      const r = rehearing(['I will send the numbers to Arjun tonight.'], '');
      const c = await call({ Priya: [] }, () => '[PASS]', {
        providers: { llm: new ScriptedModel(() => '[PASS]'), transcriber: r.transcriber, voice: new ToneVoice() },
      });
      await speakInto((f) => c.transport.handlers?.onAudio('priya', f), concat([voice(800), silence(1500)]));
      await c.session.stop();
      expect(c.turns.map((t) => t.text)).toEqual(['I will send the numbers to Arjun tonight.']);
    });
  });

  describe('with the voice of the person it stands in for', () => {
    const standIn = { mode: 'delegate', principalName: 'Dhruv', brief: { updates: 'Search is done.' } };
    const own = () => Object.assign(new ToneVoice(), { working: true });

    it('uses it, and says that it is a copy', async () => {
      const ready: string[] = [];
      const ownVoice = Object.assign(own(), { prepare: (text: string) => ready.push(text) });
      const c = await call({ Priya: ['Dhruv, how is search going?'] }, () => 'It is done.', { ownVoice }, standIn);
      await c.say('priya');
      await until(() => c.agentTurns().length === 1, 'the answer');
      expect(ownVoice.spoken.join(' ')).toMatch(/an AI standing in for Dhruv.*copy of their voice.*It is done/);
      expect(c.tone.spoken).toEqual([]);
      // Word for word what it then said first, or preparing it would have been for nothing.
      expect(ready).toEqual([ownVoice.spoken[0]]);
    });
    it('goes back to its own voice while they are in the call themselves', async () => {
      const ownVoice = own();
      const c = await call({ Priya: ['Nova, how is search going?'] }, () => 'It is done.', { ownVoice }, standIn);
      c.transport.join('user:dhruv', 'Dhruv');
      await c.say('priya');
      await until(() => c.agentTurns().length === 1, 'the answer');
      expect(ownVoice.spoken).toEqual([]);
      expect(c.tone.spoken.join(' ')).not.toContain('copy of their voice');
    });
  });

  it('learns a voice only from people who agreed, tells them, and hands over the clear moments', async () => {
    const saved: Array<[string, number]> = [];
    const c = await call({ Priya: ['So that is my update.'], Arjun: ['Mine is short.'] }, () => '[PASS]', {
      mayLearnFrom: async (id) => id === 'priya',
      saveMoments: (id, moments) => saved.push([id, moments.length]),
    });
    await sleep(20);
    expect(c.transport.closely).toEqual(['priya']);
    expect(c.transport.privately.map((m) => m.to)).toEqual([['priya']]);
    const sound = humming(150, 3.2);
    const feed = async () => {
      for (let i = 0; i < 155; i++) {
        c.transport.handlers?.onVoice?.('priya', sound.slice(i * 480, (i + 1) * 480));
        await sleep(19);
      }
    };
    await Promise.all([c.say('priya', 3000), feed()]);
    await c.say('arjun', 2500);
    await c.session.stop();
    expect(saved).toEqual([['priya', 1]]);
  });
});
