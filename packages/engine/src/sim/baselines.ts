import { soundsLikeName, words } from '../text.ts';
import type { ConversationPolicy, EngineEffect, EngineEvent, ReplyTrigger, SpeakerId, Turn } from '../types.ts';

interface BaselineOptions {
  endpointMs: number;
  /** Only answer turns containing this name. */
  wakeWord?: string;
}

/**
 * The usual one-to-one loop: fixed silence ends a turn, every turn gets an answer, any sound stops
 * playback. Good for a phone bot, and the thing to beat in a group call.
 */
export class OneToOneBot implements ConversationPolicy {
  private open = new Map<
    SpeakerId,
    { text: string[]; partial: string; start: number; end: number; speaking: boolean }
  >();
  private reply: { id: string; speaking: boolean; ready: boolean } | null = null;
  private n = 1;

  constructor(private readonly options: BaselineOptions = { endpointMs: 500 }) {}

  dispatch(e: EngineEvent): EngineEffect[] {
    const out: EngineEffect[] = [];
    switch (e.type) {
      case 'speech_started': {
        const s = this.open.get(e.speaker) ?? { text: [], partial: '', start: e.at, end: 0, speaking: true };
        s.speaking = true;
        this.open.set(e.speaker, s);
        if (this.reply) {
          out.push(
            this.reply.speaking
              ? { type: 'stop_playback', replyId: this.reply.id, reason: 'barge_in' }
              : { type: 'discard_reply', replyId: this.reply.id, reason: 'speaker_continued' },
          );
          this.reply = null;
        }
        break;
      }
      case 'speech_ended': {
        const s = this.open.get(e.speaker);
        if (s) {
          s.speaking = false;
          s.end = e.lastVoiceAt ?? e.at;
        }
        break;
      }
      case 'transcript': {
        const s = this.open.get(e.speaker);
        if (!s) break;
        if (e.final) {
          if (e.text) s.text.push(e.text);
          s.partial = '';
        } else s.partial = e.text;
        break;
      }
      case 'reply_ready':
        if (this.reply?.id === e.replyId) {
          this.reply.speaking = true;
          out.push({ type: 'start_playback', replyId: e.replyId });
        }
        break;
      case 'reply_finished':
      case 'reply_failed':
        if (this.reply?.id === e.replyId) this.reply = null;
        break;
    }

    for (const [speaker, s] of this.open) {
      if (s.speaking || e.at - s.end < this.options.endpointMs) continue;
      const text = [...s.text, s.partial].filter(Boolean).join(' ');
      this.open.delete(speaker);
      const wake = this.options.wakeWord;
      if (!text || (wake && !words(text).some((w) => soundsLikeName(w, wake)))) continue;
      if (this.reply) continue;
      const turn: Turn = {
        id: `t${this.n}`,
        speaker,
        text,
        startedAt: s.start,
        endedAt: s.end,
        addressee: { target: { kind: 'agent' }, agentProbability: 1, signals: [] },
      };
      const trigger: ReplyTrigger = {
        kind: 'addressed',
        turns: [turn],
        urgency: 'normal',
        reason: '',
        reconsider: false,
      };
      this.reply = { id: `r${this.n++}`, speaking: false, ready: false };
      out.push({ type: 'prepare_reply', replyId: this.reply.id, trigger });
    }
    return out;
  }
}
