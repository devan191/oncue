import { describe, expect, it } from 'vitest';
import { Room } from './harness.ts';

describe('taking turns', () => {
  it('answers when called, after the person has finished', () => {
    const room = new Room();
    room.say('priya', 'Nova, when is the demo?');
    expect(room.count('prepare_reply')).toBe(0);
    room.wait(500);
    expect(room.of('prepare_reply')[0]?.trigger).toMatchObject({ kind: 'addressed', turns: [{ speaker: 'priya' }] });
    room.ready();
    room.wait(20);
    expect(room.count('start_playback')).toBe(1);
  });

  it('takes a correction of the whole turn instead of adding to it', () => {
    const room = new Room();
    const hear = (text: string, final: boolean) =>
      room.send({ type: 'transcript', at: room.now, speaker: 'priya', text, final, whole: true });
    room.start('priya');
    room.wait(600);
    hear('Over, when is', false);
    room.send({ type: 'speech_ended', at: room.now, speaker: 'priya' });
    hear('Over, when is', true);
    room.wait(200);
    room.start('priya');
    room.wait(600);
    hear('Nova, when is the', false);
    room.send({ type: 'speech_ended', at: room.now, speaker: 'priya' });
    hear('Nova, when is the', true);
    room.wait(60);
    // Thought better of it after the pause, too.
    hear('Nova, when is the demo?', true);
    room.wait(900);
    expect(room.of('turn_committed').map((t) => t.turn.text)).toEqual(['Nova, when is the demo?']);
    expect(room.count('prepare_reply')).toBe(1);
  });

  it('never starts over somebody who is speaking', () => {
    const room = new Room();
    room.say('priya', 'Nova, when is the demo?');
    room.wait(500);
    room.start('arjun');
    room.ready();
    room.wait(3000);
    expect(room.count('start_playback')).toBe(0);
    expect(room.of('hand').at(-1)).toMatchObject({ raised: true });
    room.end('arjun', 'uh huh');
    room.wait(2000);
    expect(room.count('start_playback')).toBe(1);
    expect(room.of('hand').at(-1)).toMatchObject({ raised: false });
  });

  it('thinks again if the conversation moved on while it waited', () => {
    const room = new Room();
    room.say('priya', 'Nova, when is the demo?');
    room.wait(500);
    room.say('arjun', 'The client asked to move everything by a week.', 2000);
    room.wait(1500);
    expect(room.of('discard_reply')[0]?.reason).toBe('context_changed');
    expect(room.of('prepare_reply').at(-1)?.trigger.reconsider).toBe(true);
  });

  it('merges two people asking at once into one reply', () => {
    const room = new Room();
    room.say('priya', 'Nova, who is on call?');
    room.wait(400);
    room.say('arjun', 'Nova, and is the runbook ready?');
    room.wait(1000);
    const last = room.of('prepare_reply').at(-1);
    expect(last?.trigger.turns.map((t) => t.speaker)).toEqual(['priya', 'arjun']);
  });

  it('drops a reply nobody made room for', () => {
    const room = new Room();
    room.say('priya', 'Nova, when is the demo?');
    room.wait(500);
    room.start('arjun');
    room.ready();
    room.wait(12_500);
    expect(room.of('discard_reply').at(-1)?.reason).toBe('stale');
  });

  it('forgets a question that was withdrawn', () => {
    const room = new Room();
    room.say('arjun', 'Nova, can you pull up the numbers?');
    room.wait(500);
    room.say('arjun', 'Never mind, found them.', 800);
    room.wait(2000);
    expect(room.of('discard_reply')[0]?.reason).toBe('retracted');
    expect(room.count('start_playback')).toBe(0);
  });

  it('does not answer somebody who has left', () => {
    const room = new Room();
    room.say('arjun', 'Nova, when is the demo?');
    room.wait(500);
    room.send({ type: 'participant_left', at: room.now, speaker: 'arjun' });
    expect(room.count('discard_reply')).toBe(1);
  });

  it('commits the turn even if the transcriber never sends a final', () => {
    const room = new Room();
    room.start('priya');
    room.wait(800);
    room.partial('priya', 'Nova, when is the demo?');
    room.send({ type: 'speech_ended', at: room.now, speaker: 'priya' });
    room.wait(1500);
    expect(room.count('prepare_reply')).toBe(1);
  });
});

describe('speculative generation', () => {
  it('reuses the early reply if the guess was right', () => {
    const room = new Room({ speculative: true });
    room.say('priya', 'Nova tell me the new demo date');
    room.wait(260);
    expect(room.count('prepare_reply')).toBe(1);
    room.ready();
    expect(room.count('start_playback')).toBe(0);
    room.wait(600);
    expect(room.count('prepare_reply')).toBe(1);
    expect(room.count('start_playback')).toBe(1);
  });
  it('throws it away if the person carries on', () => {
    const room = new Room({ speculative: true });
    room.say('priya', 'Nova tell me the new demo date');
    room.wait(260);
    room.start('priya');
    expect(room.of('discard_reply')[0]?.reason).toBe('speaker_continued');
  });
});

describe('being talked over', () => {
  it('lowers its voice, then stops for a real interruption', () => {
    const room = new Room();
    const id = room.getTalking();
    room.wait(1000);
    room.start('arjun');
    room.wait(140);
    expect(room.of('set_gain').at(-1)).toMatchObject({ replyId: id, gain: 0.3 });
    room.wait(300);
    room.partial('arjun', 'sorry which region');
    expect(room.of('stop_playback')).toMatchObject([{ replyId: id, reason: 'barge_in' }]);
  });

  it('stops at once for "hold on"', () => {
    const room = new Room();
    room.getTalking();
    room.start('arjun');
    room.wait(200);
    room.partial('arjun', 'hold on');
    expect(room.of('stop_playback')[0]?.reason).toBe('stop_phrase');
  });

  it('talks through "mm-hmm" and goes back to full volume', () => {
    const room = new Room();
    room.getTalking();
    room.say('arjun', 'mm-hmm', 400);
    room.wait(1500);
    expect(room.count('stop_playback')).toBe(0);
    expect(room.of('set_gain').at(-1)?.gain).toBe(1);
  });

  it('pauses for a long noise and picks up again', () => {
    const room = new Room();
    room.getTalking();
    room.say('arjun', '', 1200);
    room.wait(800);
    expect(room.log.map((e) => e.type).filter((t) => /playback/.test(t))).toEqual([
      'start_playback',
      'pause_playback',
      'resume_playback',
    ]);
  });

  it('answers the person who interrupted, if it was a question', () => {
    const room = new Room();
    room.getTalking('priya');
    room.start('arjun');
    room.wait(900);
    room.end('arjun', 'Sorry, which region goes first?');
    room.wait(1200);
    expect(room.of('prepare_reply').at(-1)?.trigger.turns[0]?.speaker).toBe('arjun');
  });
});

describe('speaking up unprompted', () => {
  const ask = (room: Room) => room.say('priya', 'Does anyone know when the review is?');

  it('leaves an open question to people first, then helps', () => {
    const room = new Room({ proactivity: 'balanced' });
    ask(room);
    room.wait(1500);
    expect(room.count('prepare_reply')).toBe(0);
    room.wait(2000);
    expect(room.of('prepare_reply')[0]?.trigger.kind).toBe('open_question');
  });
  it('stays out of it if someone answers, or if set to quiet', () => {
    const answered = new Room({ proactivity: 'balanced' });
    ask(answered);
    answered.wait(800);
    answered.say('arjun', 'It is on Thursday at four.');
    answered.wait(5000);
    expect(answered.count('prepare_reply')).toBe(0);

    const quiet = new Room({ proactivity: 'quiet' });
    ask(quiet);
    quiet.wait(8000);
    expect(quiet.count('prepare_reply')).toBe(0);
  });

  const critical = { type: 'interjection', urgency: 'critical', reason: 'wrong date' } as const;
  const overMonologue = (canInterrupt: boolean) => {
    const room = new Room({ proactivity: 'active', canInterrupt });
    room.start('arjun');
    room.wait(1000);
    room.partial('arjun', 'so we launch on friday and then');
    room.send({ ...critical, at: room.now });
    room.ready();
    room.wait(4000);
    return room;
  };
  it('cuts in only if it has been allowed to', () => {
    expect(
      overMonologue(true)
        .of('decision')
        .some((d) => d.decision.kind === 'interrupt'),
    ).toBe(true);
    expect(overMonologue(false).count('start_playback')).toBe(0);
  });
  it('gives way if the person it cut off keeps going', () => {
    const room = overMonologue(true);
    room.wait(1000);
    expect(room.of('stop_playback')[0]?.reason).toBe('barge_in');
  });
  it('does not speak up again straight away', () => {
    const room = new Room({ proactivity: 'active' });
    const high = { type: 'interjection', urgency: 'high', reason: 'a point' } as const;
    room.send({ ...high, at: room.now });
    room.ready();
    room.wait(1000);
    room.finish();
    room.wait(5000);
    room.send({ ...high, at: room.now });
    expect(room.count('prepare_reply')).toBe(1);
  });
});

describe('control', () => {
  it('goes quiet at once when muted and stays quiet', () => {
    const room = new Room();
    room.getTalking();
    room.send({ type: 'command', at: room.now, command: 'mute' });
    expect(room.of('stop_playback')[0]?.reason).toBe('muted');
    room.say('priya', 'Nova, are you there?');
    room.wait(2000);
    expect(room.count('prepare_reply')).toBe(1);
    room.send({ type: 'command', at: room.now, command: 'unmute' });
    room.say('priya', 'Nova, are you there?');
    room.wait(2000);
    expect(room.count('prepare_reply')).toBe(2);
  });

  it('stops two AIs from talking to each other for ever', () => {
    const room = new Room({}, ['Priya']);
    room.send({ type: 'participant_joined', at: 0, participant: { id: 'bot', name: 'Scout', isAgent: true } });
    for (let i = 0; i < 6; i++) {
      const before = room.count('prepare_reply');
      room.say('bot', 'Nova, what do you think about that?');
      room.wait(1000);
      if (room.count('prepare_reply') > before) {
        room.ready();
        room.wait(500);
        room.finish();
      }
    }
    expect(room.count('prepare_reply')).toBe(2);
    room.say('priya', 'Nova, what do you think?');
    room.wait(1000);
    expect(room.count('prepare_reply')).toBe(3);
  });
});
