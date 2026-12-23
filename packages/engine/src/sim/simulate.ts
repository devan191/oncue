import { isBackchannel, words } from '../text.ts';
import type { ConversationPolicy, EngineEvent, ReplyTrigger } from '../types.ts';
import { makeRandom, parseLine } from './script.ts';
import type { LatencyModel, Line, PlayedReply, Scenario, Segment, SimulationResult, TimelineMark } from './types.ts';

export const DEFAULT_LATENCY: LatencyModel = {
  wordsPerSecond: 2.9,
  vadHangover: 200,
  vadOnset: 60,
  partialLag: 260,
  finalLag: 180,
  replyFirstAudio: 750,
  interjectionCheck: 500,
};

const TICK = 20;

export interface SimulationOptions {
  latency?: Partial<LatencyModel>;
  /** Same seed, same conversation. */
  seed?: number;
}

type Action = () => void;

/**
 * Plays a scripted group conversation against a policy in virtual time. People react to what the
 * agent actually does (they wait for it, or talk over it), which a fixed recording cannot do.
 */
export function simulate(
  scenario: Scenario,
  policy: ConversationPolicy,
  options: SimulationOptions = {},
): SimulationResult {
  const lat = { ...DEFAULT_LATENCY, ...options.latency };
  const random = makeRandom(options.seed ?? 1);
  const agentId = 'agent';

  let now = 0;
  const queue = new Map<number, Action[]>();
  const at = (time: number, action: Action) => {
    // Never schedule into the tick being processed, or it would be missed.
    const slot = Math.max(now + TICK, Math.round(time / TICK) * TICK);
    const list = queue.get(slot);
    if (list) list.push(action);
    else queue.set(slot, [action]);
  };

  const segments: Segment[] = [];
  const marks: TimelineMark[] = [];
  const decisions: SimulationResult['decisions'] = [];
  const states: SimulationResult['states'] = [];
  const played: PlayedReply[] = [];
  const gainChanges: Array<{ at: number; gain: number }> = [];
  let generated = 0;
  let replyIndex = 0;
  let lastActivity = 0;

  // ---- the agent's voice
  interface Voice {
    replyId: string;
    trigger: ReplyTrigger;
    text: string;
    duration: number;
    position: number;
    playing: boolean;
    segment: Segment | null;
    record: PlayedReply | null;
  }
  const prepared = new Map<string, Voice>();
  let voice: Voice | null = null;
  const onAgentStart: Action[] = [];
  const onAgentDone: Action[] = [];
  const flush = (list: Action[]) => {
    for (const a of list.splice(0)) a();
  };

  const send = (event: EngineEvent) => {
    for (const fx of policy.dispatch(event)) {
      switch (fx.type) {
        case 'prepare_reply': {
          generated++;
          marks.push({ at: now, kind: 'prepare' });
          const scripted =
            fx.trigger.kind === 'interjection'
              ? scenario.interjections?.find((i) => i.reason === fx.trigger.reason)?.reply
              : undefined;
          const text = scripted ?? scenario.replies[Math.min(replyIndex, scenario.replies.length - 1)] ?? 'Sure.';
          prepared.set(fx.replyId, {
            replyId: fx.replyId,
            trigger: fx.trigger,
            text,
            duration: (words(text).length / lat.wordsPerSecond) * 1000,
            position: 0,
            playing: false,
            segment: null,
            record: null,
          });
          const id = fx.replyId;
          at(now + lat.replyFirstAudio * (0.85 + random() * 0.3), () => {
            if (prepared.has(id)) send({ type: 'reply_ready', at: now, replyId: id });
          });
          break;
        }
        case 'discard_reply':
          prepared.delete(fx.replyId);
          marks.push({ at: now, kind: 'discard' });
          break;
        case 'start_playback': {
          const v = prepared.get(fx.replyId);
          if (!v) break;
          prepared.delete(fx.replyId);
          if (v.trigger.kind !== 'interjection') replyIndex++;
          v.playing = true;
          v.segment = { speaker: agentId, start: now, end: now, text: v.text, kind: 'agent' };
          v.record = {
            replyId: v.replyId,
            start: now,
            end: now,
            cutOff: false,
            quietAt: null,
            answered: answeredLines(v.trigger),
            unprompted: v.trigger.kind === 'interjection',
          };
          segments.push(v.segment);
          played.push(v.record);
          gainChanges.push({ at: now, gain: 1 });
          voice = v;
          flush(onAgentStart);
          break;
        }
        case 'pause_playback':
          if (voice) voice.playing = false;
          if (voice?.segment) voice.segment.end = now;
          if (voice?.record) voice.record.quietAt = now;
          marks.push({ at: now, kind: 'pause' });
          break;
        case 'resume_playback':
          if (voice) {
            voice.playing = true;
            if (voice.record) voice.record.quietAt = null;
            voice.segment = { speaker: agentId, start: now, end: now, text: '(continues)', kind: 'agent' };
            segments.push(voice.segment);
          }
          marks.push({ at: now, kind: 'resume' });
          break;
        case 'stop_playback':
          if (voice) {
            if (voice.segment && voice.playing) voice.segment.end = now;
            if (voice.segment) voice.segment.cutOff = true;
            if (voice.record) {
              voice.record.end = now;
              voice.record.cutOff = true;
              voice.record.quietAt ??= now;
            }
            voice = null;
            flush(onAgentDone);
          }
          break;
        case 'set_gain':
          gainChanges.push({ at: now, gain: fx.gain });
          marks.push({ at: now, kind: fx.gain < 1 ? 'duck' : 'unduck' });
          break;
        case 'hand':
          marks.push({ at: now, kind: fx.raised ? 'hand_up' : 'hand_down' });
          break;
        case 'floor_state':
          states.push({ at: now, state: fx.state });
          break;
        case 'decision':
          decisions.push(fx.decision);
          break;
        case 'turn_committed':
          break;
      }
    }
  };

  // ---- the humans
  const lineSpans: Array<{ start: number; end: number } | null> = scenario.lines.map(() => null);
  let linesLeft = scenario.lines.length;

  const answeredLines = (trigger: ReplyTrigger): number[] => {
    const hit = new Set<number>();
    for (const t of trigger.turns) {
      let best = -1;
      scenario.lines.forEach((l, i) => {
        const span = lineSpans[i];
        // A turn can swallow several lines by one person; credit the last one it covers.
        if (span && l.speaker === t.speaker && l.noiseMs === undefined && span.start <= t.endedAt + 40) best = i;
      });
      if (best >= 0) hit.add(best);
    }
    return [...hit];
  };

  const heard = (text: string) => {
    for (const i of scenario.interjections ?? []) {
      if (fired.has(i.onText) || !text.toLowerCase().includes(i.onText.toLowerCase())) continue;
      fired.add(i.onText);
      at(now + lat.interjectionCheck, () =>
        send({ type: 'interjection', at: now, urgency: i.urgency, reason: i.reason }),
      );
    }
  };
  const fired = new Set<string>();

  const speak = (index: number, start: number) => {
    const line = scenario.lines[index] as Line;
    const { speaker } = line;
    let end: number;

    if (line.noiseMs !== undefined) {
      end = start + line.noiseMs;
      at(start + lat.vadOnset, () => send({ type: 'speech_started', at: now, speaker }));
      at(end + lat.vadHangover, () => send({ type: 'speech_ended', at: now, speaker, lastVoiceAt: end }));
      at(end + lat.vadHangover + lat.finalLag, () =>
        send({ type: 'transcript', at: now, speaker, text: '', final: true }),
      );
      segments.push({ speaker, start, end, text: '(noise)', kind: 'noise', lineIndex: index });
    } else {
      let t = start;
      for (const chunk of parseLine(line.text)) {
        if (chunk.pause) {
          t += chunk.pause;
          continue;
        }
        const chunkStart = t;
        const tokens = chunk.text.split(/\s+/).filter(Boolean);
        const spoken: string[] = [];
        at(chunkStart + lat.vadOnset, () => send({ type: 'speech_started', at: now, speaker }));
        tokens.forEach((token, k) => {
          t += (1000 / lat.wordsPerSecond) * (0.8 + random() * 0.4) * (0.6 + Math.min(token.length, 9) / 12);
          spoken.push(token);
          if (k % 2 === 1 && k < tokens.length - 1) {
            const partial = spoken.join(' ');
            at(t + lat.partialLag, () => {
              send({ type: 'transcript', at: now, speaker, text: partial, final: false });
              heard(partial);
            });
          }
        });
        const chunkEnd = t;
        segments.push({
          speaker,
          start: chunkStart,
          end: chunkEnd,
          text: chunk.text,
          kind: 'speech',
          lineIndex: index,
        });
        at(chunkEnd + lat.vadHangover, () => send({ type: 'speech_ended', at: now, speaker, lastVoiceAt: chunkEnd }));
        at(chunkEnd + lat.vadHangover + lat.finalLag, () => {
          send({ type: 'transcript', at: now, speaker, text: chunk.text, final: true });
          heard(chunk.text);
        });
      }
      end = t;
    }
    lineSpans[index] = { start, end };
    lastActivity = Math.max(lastActivity, end);
    at(end, () => {
      linesLeft--;
    });
    schedule(index + 1, end);
  };

  const schedule = (index: number, prevEnd: number) => {
    const line = scenario.lines[index];
    if (!line) return;
    const when = line.when ?? { after: 'prev', gap: 350 };
    if (when.after === 'prev') {
      const start = Math.max(prevEnd + when.gap, now + TICK);
      at(start, () => speak(index, now));
      return;
    }
    const timeout = when.timeout ?? 5000;
    let done = false;
    const go = (delay: number) => () => {
      if (done) return;
      done = true;
      at(now + delay, () => speak(index, now));
    };
    const skip = () => {
      if (done) return;
      done = true;
      if (when.after === 'agent_start') {
        // Nobody to talk over, so this line never happens.
        linesLeft--;
        schedule(index + 1, now);
      } else {
        at(now + TICK, () => speak(index, now));
      }
    };
    at(prevEnd, () => {
      if (when.after === 'agent_start') {
        if (voice) go(when.gap)();
        else onAgentStart.push(go(when.gap));
      } else {
        onAgentDone.push(go(when.gap));
      }
      // If the agent is mid-reply at the timeout, keep waiting for it to finish.
      const check = () => {
        if (done) return;
        if (when.after === 'agent_done' && voice) at(now + 200, check);
        else skip();
      };
      at(now + timeout, check);
    });
  };

  for (const participant of scenario.participants) send({ type: 'participant_joined', at: 0, participant });
  schedule(0, 0);

  const HARD_STOP = 240_000;
  while (now < HARD_STOP) {
    now += TICK;
    const actions = queue.get(now);
    if (actions) {
      queue.delete(now);
      for (const a of actions) a();
    }
    const v = voice as Voice | null;
    if (v?.playing) {
      v.position += TICK;
      if (v.segment) v.segment.end = now;
      if (v.record) v.record.end = now;
      lastActivity = now;
      if (v.position >= v.duration) {
        voice = null;
        send({ type: 'reply_finished', at: now, replyId: v.replyId, spokenText: v.text });
        flush(onAgentDone);
      }
    }
    send({ type: 'tick', at: now });
    if (linesLeft <= 0 && queue.size === 0 && !voice && now - lastActivity > 6000) break;
  }

  const result: SimulationResult = {
    scenario,
    durationMs: Math.max(...segments.map((s) => s.end), 0) + 800,
    segments: segments.sort((a, b) => a.start - b.start),
    marks,
    decisions,
    replies: played,
    states,
    generated,
    score: undefined as never,
  };
  result.score = score(result, lineSpans, gainChanges);
  return result;
}

function score(
  r: SimulationResult,
  spans: Array<{ start: number; end: number } | null>,
  gains: Array<{ at: number; gain: number }>,
): SimulationResult['score'] {
  const s: SimulationResult['score'] = {
    shouldReply: 0,
    replied: 0,
    shouldStaySilent: 0,
    falseReplies: 0,
    latencies: [],
    shouldYield: 0,
    yielded: 0,
    shouldContinue: 0,
    falseYields: 0,
    stopTimes: [],
    duckTimes: [],
    talkOverMs: 0,
    passed: false,
    failures: [],
  };
  const quote = (i: number) => `"${(r.scenario.lines[i] as Line).text.replace(/\[\d+\]\s*/g, '').slice(0, 48)}"`;

  r.scenario.lines.forEach((line, i) => {
    const span = spans[i];
    const reply = r.replies.find((p) => p.answered.includes(i));
    if (line.expect === 'reply') {
      s.shouldReply++;
      if (reply && span) {
        s.replied++;
        // Waiting for someone else to finish is good manners, not latency.
        const heldUntil = r.segments
          .filter((x) => x.kind === 'speech' && x.end <= reply.start)
          .reduce((m, x) => Math.max(m, x.end), span.end);
        s.latencies.push(Math.max(0, reply.start - heldUntil));
      } else s.failures.push(`no answer to ${quote(i)}`);
    } else if (line.expect === 'silent') {
      s.shouldStaySilent++;
      if (reply) {
        s.falseReplies++;
        s.failures.push(`spoke when it should not have after ${quote(i)}`);
      }
    }
    if (line.yieldTo !== undefined) {
      if (line.yieldTo) s.shouldYield++;
      else s.shouldContinue++;
      const under = span && r.replies.find((p) => p.start <= span.start && p.end >= span.start);
      const gaveWay = Boolean(under?.cutOff && span && under.end <= span.end + 1500);
      if (line.yieldTo) {
        if (gaveWay && span && under) {
          s.yielded++;
          const quiet = under.quietAt ?? under.end;
          s.stopTimes.push(quiet - span.start);
          const duck = gains.find((g) => g.gain < 1 && g.at >= span.start)?.at ?? quiet;
          s.duckTimes.push(Math.min(duck, quiet) - span.start);
        } else s.failures.push(`did not give way to ${quote(i)}`);
      } else if (gaveWay) {
        s.falseYields++;
        s.failures.push(`stopped for ${line.noiseMs !== undefined ? 'background noise' : quote(i)}`);
      }
    }
  });

  const gainAt = (t: number) => {
    let g = 1;
    for (const c of gains) if (c.at <= t) g = c.gain;
    return g;
  };
  const agent = r.segments.filter((x) => x.kind === 'agent');
  for (const h of r.segments) {
    if (h.kind !== 'speech' || isBackchannel(h.text)) continue;
    for (const a of agent) {
      for (let t = Math.max(h.start, a.start); t < Math.min(h.end, a.end); t += TICK) {
        if (gainAt(t) === 1) s.talkOverMs += TICK;
      }
    }
  }
  s.passed = s.failures.length === 0;
  return s;
}
