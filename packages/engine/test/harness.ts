import { type EngineConfig, type EngineEffect, FloorController, makeConfig, type TimingConfig } from '../src/index.ts';

/** Drives a controller by hand in virtual time. */
export class Room {
  now = 0;
  log: EngineEffect[] = [];
  readonly floor: FloorController;

  constructor(
    config: Partial<Omit<EngineConfig, 'timing'>> & { timing?: Partial<TimingConfig> } = {},
    people = ['Priya', 'Arjun', 'Meera'],
  ) {
    this.floor = new FloorController(makeConfig({ speculative: false, ...config }));
    for (const name of people) {
      this.send({ type: 'participant_joined', at: 0, participant: { id: name.toLowerCase(), name } });
    }
  }
  send(event: Parameters<FloorController['dispatch']>[0]) {
    const fx = this.floor.dispatch(event);
    this.log.push(...fx);
    return fx;
  }
  wait(ms: number) {
    const from = this.log.length;
    for (const end = this.now + ms; this.now < end; ) {
      this.now += 20;
      this.send({ type: 'tick', at: this.now });
    }
    return this.log.slice(from);
  }
  start(speaker: string) {
    this.send({ type: 'speech_started', at: this.now, speaker });
  }
  partial(speaker: string, text: string) {
    this.send({ type: 'transcript', at: this.now, speaker, text, final: false });
  }
  end(speaker: string, text: string) {
    this.send({ type: 'speech_ended', at: this.now, speaker });
    this.send({ type: 'transcript', at: this.now, speaker, text, final: true });
  }
  /** A whole utterance; leaves the clock at the end of speech. */
  say(speaker: string, text: string, ms = 1000) {
    this.start(speaker);
    this.wait(ms);
    this.end(speaker, text);
  }
  ready() {
    const id = this.lastPrepared();
    this.send({ type: 'reply_ready', at: this.now, replyId: id });
    return id;
  }
  finish(spokenText = 'Done.') {
    this.send({ type: 'reply_finished', at: this.now, replyId: this.lastPrepared(), spokenText });
  }
  /** Ask, prepare and start speaking. */
  getTalking(speaker = 'priya') {
    this.say(speaker, 'Nova, walk us through the plan.');
    this.wait(1200);
    const id = this.ready();
    this.wait(40);
    return id;
  }
  lastPrepared(): string {
    const fx = this.log.findLast((e) => e.type === 'prepare_reply');
    if (fx?.type !== 'prepare_reply') throw new Error('nothing was prepared');
    return fx.replyId;
  }
  count(type: EngineEffect['type']) {
    return this.log.filter((e) => e.type === type).length;
  }
  of<T extends EngineEffect['type']>(type: T) {
    return this.log.filter((e): e is Extract<EngineEffect, { type: T }> => e.type === type);
  }
}
