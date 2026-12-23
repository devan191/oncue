import type { EngineConfig } from './config.ts';
import { isOpenQuestion, isQuestion, soundsLikeName, words } from './text.ts';
import type { Addressee, AddressTarget, Participant, SpeakerId } from './types.ts';

export interface AddressContext {
  speaker: SpeakerId;
  /** Everyone in the room except the agent itself. */
  others: Participant[];
  /** Time between the agent's last words and the start of this turn. */
  msSinceAgentSpoke: number | null;
  /** Who the agent was last talking to. If it was interrupted, the interrupter comes first. */
  agentLastSpokeTo: SpeakerId[];
  agentAskedQuestion: boolean;
  /** This person just talked over the agent and won the floor. */
  interruptedAgent: boolean;
  /** Has another person taken a turn since the agent spoke? */
  othersSpokeSince: boolean;
}

type NameUse = 'vocative' | 'relayed' | 'mentioned' | null;

const REFERENTIAL_BEFORE = new Set(
  (
    'with from about for by to of told asked tell than like and or was is the our that using via unlike because since ' +
    'through without'
  ).split(' '),
);
const THIRD_PERSON_AFTER = new Set(
  (
    "said says told was is isn't wasn't did didn't does doesn't has had will would thinks thought mentioned " +
    'suggested already just usually also wrote sent got made and or'
  ).split(' '),
);
const GREETINGS = new Set(
  (
    'hey hi hello ok okay so well yo thanks and yeah no alright right sorry actually but ' +
    'accha achha acha arre are haan yaar suno aur namaste'
  ).split(' '),
);
/** "Nova is it ready" is a question to Nova; "Nova is ready" is a statement about it. */
const AUXILIARIES = new Set("is isn't was wasn't did didn't does doesn't has had will would".split(' '));
const INVERTED_SUBJECT = new Set('it there we this that you they he she i any everyone everything'.split(' '));

/**
 * Is a name being called ("Nova, when is…"), relayed ("let's ask Nova…") or only talked about
 * ("Nova said that yesterday")? Saying the agent's name is not the same as talking to it.
 */
export function nameUse(text: string, names: string[]): NameUse {
  let best: NameUse = null;
  const rank = { mentioned: 1, relayed: 2, vocative: 3 } as const;
  const consider = (use: Exclude<NameUse, null>) => {
    if (!best || rank[use] > rank[best]) best = use;
  };

  for (const clause of text.split(/(?<=[.!?;])\s+/)) {
    const tokens = clause.match(/[\p{L}\p{N}'’]+|[^\s\p{L}\p{N}'’]+/gu) ?? [];
    for (const name of names) {
      const parts = name.split(/\s+/);
      const first = parts[0] as string;
      for (let i = 0; i < tokens.length; i++) {
        if (!soundsLikeName(tokens[i] as string, first)) continue;
        if (/['’]s$/i.test(tokens[i] as string) && first.toLowerCase() !== (tokens[i] as string).toLowerCase()) {
          // "Nova's" is either possession or "Nova is"; neither is a call.
          consider('mentioned');
          continue;
        }
        const before = tokens.slice(0, i).map((t) => t.toLowerCase());
        let j = i + 1;
        while (j < tokens.length && parts.slice(1).some((p) => soundsLikeName(tokens[j] as string, p))) j++;
        const next = tokens[j]?.toLowerCase();
        const prevWord = before.filter((t) => /[\p{L}\p{N}]/u.test(t)).pop();
        const prevToken = before[before.length - 1];

        if (prevWord === 'ask' || (prevWord === 'have' && before.includes("let's"))) {
          consider('relayed');
          continue;
        }
        if (prevWord && REFERENTIAL_BEFORE.has(prevWord) && !GREETINGS.has(prevWord) && prevToken !== ',') {
          consider('mentioned');
          continue;
        }
        const onlyGreetingBefore = before.every((t) => !/[\p{L}\p{N}]/u.test(t) || GREETINGS.has(t));
        const commaAfter = next !== undefined && /^[,:?!-]/.test(next);
        const atEnd = next === undefined || /^[.?!]/.test(next);
        if (onlyGreetingBefore) {
          const inverted = AUXILIARIES.has(next ?? '') && INVERTED_SUBJECT.has(tokens[j + 1]?.toLowerCase() ?? '');
          if (next && !commaAfter && THIRD_PERSON_AFTER.has(next) && !inverted) consider('mentioned');
          else consider('vocative');
        } else if (prevToken === ',' && (commaAfter || atEnd)) {
          consider('vocative');
        } else if (atEnd && (isQuestion(clause) || /\b(you|your|please|thanks|thank)\b/i.test(clause))) {
          // Transcribers drop the comma in "what do you think Nova?".
          consider('vocative');
        } else {
          consider('mentioned');
        }
      }
    }
  }
  return best;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Works out who a turn is for. A small additive model with hand-set log-odds: it runs on every
 * partial transcript with no network call, and every point it awards can be shown to the user.
 */
export function detectAddressee(
  text: string,
  ctx: AddressContext,
  config: Pick<EngineConfig, 'agentName' | 'aliases' | 'timing'>,
): Addressee {
  const signals: Array<{ weight: number; label: string }> = [];
  const add = (weight: number, label: string) => signals.push({ weight, label });
  const people = ctx.others.filter((p) => p.id !== ctx.speaker);
  const question = isQuestion(text);

  const agentUse = nameUse(text, [config.agentName, ...config.aliases]);
  if (agentUse === 'vocative') add(6, `called ${config.agentName} by name`);
  else if (agentUse === 'relayed') add(5, `asked the room to check with ${config.agentName}`);
  else if (agentUse === 'mentioned') add(question ? -0.5 : -1.5, `talked about ${config.agentName}, not to it`);

  let calledPerson: Participant | undefined;
  for (const p of people) {
    if (nameUse(text, [p.name]) === 'vocative') {
      calledPerson = p;
      break;
    }
  }
  if (calledPerson) add(agentUse === 'vocative' ? -1.5 : -6, `called ${calledPerson.name} by name`);

  const humans = people.filter((p) => !p.isAgent);
  if (humans.length === 0) {
    add(5, 'nobody else is in the call');
  } else {
    const recent = ctx.msSinceAgentSpoke;
    const window = config.timing.followUpWindow;
    if (recent !== null && recent < window && !calledPerson && agentUse !== 'mentioned') {
      const freshness = 1 - recent / window;
      if (ctx.agentLastSpokeTo.includes(ctx.speaker) && !ctx.othersSpokeSince) {
        const secondPerson = /\b(you|your|yours)\b/i.test(text);
        if (ctx.agentAskedQuestion) add(4.5 * freshness + 0.5, 'answering a question the agent asked');
        else if (question) add(4 * freshness + 0.6, 'follow-up question right after the agent spoke');
        else if (secondPerson) add(3 * freshness, 'spoke to the agent straight after it answered');
      } else if (question && !ctx.othersSpokeSince) {
        // Anyone may pick up on what the agent just said, but the link fades faster.
        add(3.6 * Math.max(0, 1 - (2.5 * recent) / window), 'question right after the agent spoke');
      }
    }
    if (ctx.interruptedAgent && !calledPerson) {
      if (ctx.agentLastSpokeTo.slice(1).includes(ctx.speaker)) add(3.4, 'cut in on the answer to their own question');
      else add(question ? 3.4 : 2, 'cut in while the agent was talking');
    }
  }
  if (ctx.others.find((p) => p.id === ctx.speaker)?.isAgent) add(-1.5, 'another AI is speaking');

  const open = isOpenQuestion(text) && !calledPerson;
  const agentProbability = sigmoid(signals.reduce((s, x) => s + x.weight, -2.4));

  let target: AddressTarget;
  if (agentProbability >= 0.5) target = { kind: 'agent' };
  else if (calledPerson) target = { kind: 'participant', id: calledPerson.id };
  else if (open) target = { kind: 'room' };
  else target = { kind: 'unknown' };
  if (open && target.kind === 'room') add(0.1, 'open question to the room');

  signals.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  if (signals.length === 0) {
    signals.push({ weight: 0, label: words(text).length === 0 ? 'no words' : 'no sign it was meant for the agent' });
  }
  return { target, agentProbability, signals: signals.map((s) => s.label) };
}
