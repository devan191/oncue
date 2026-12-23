import { extractWatchTerms, SalienceGate, type Turn, type Urgency, words } from '@interject/engine';
import { z } from 'zod';
import { collect, type LanguageModel } from '../providers/types.ts';
import { interjectionMessages, type PromptContext } from './prompts.ts';

const Verdict = z.object({
  speak: z.boolean(),
  urgency: z.enum(['normal', 'high', 'critical']).catch('normal'),
  reason: z.string().min(1).max(200),
  say: z.string().min(1).max(400),
});

export interface Interjection {
  urgency: Urgency;
  reason: string;
  say: string;
}

/** Re-read somebody's unfinished sentence only after this many new words. */
const PARTIAL_STEP = 10;

/**
 * Decides whether anything is worth saying unasked. A free local filter runs on every turn; the
 * model is asked only when the filter fires, at most every 20 seconds, and never once the day's
 * allowance runs low, so replies to real questions always come first.
 */
export class Interjector {
  private readonly gate: SalienceGate;
  private readonly enabled: boolean;
  private busy = false;
  private partialWords = new Map<string, number>();

  constructor(
    private readonly llm: LanguageModel,
    private readonly context: () => PromptContext,
    private readonly onProposal: (i: Interjection) => void,
    private readonly onError: (e: Error) => void,
  ) {
    const { settings } = context();
    const { update, context: background } = settings.brief;
    const terms = extractWatchTerms(`${update}\n${background}`);
    this.enabled = settings.proactivity !== 'quiet' && terms.length > 0;
    this.gate = new SalienceGate({ watchTerms: terms, minIntervalMs: 20_000, threshold: 0.5 });
  }

  considerTurn(turn: Turn, speakerName: string, now: number): void {
    this.partialWords.delete(turn.speaker);
    this.consider(turn, speakerName, now);
  }

  /** Long monologues: waiting for the end would be too late to prevent the mistake. */
  considerPartial(speaker: string, speakerName: string, text: string, now: number): void {
    if (!this.context().settings.canInterrupt) return;
    const n = words(text).length;
    if (n - (this.partialWords.get(speaker) ?? 0) < PARTIAL_STEP) return;
    this.partialWords.set(speaker, n);
    const addressee = { target: { kind: 'unknown' as const }, agentProbability: 0, signals: [] };
    this.consider({ id: 'partial', speaker, text, startedAt: now, endedAt: now, addressee }, speakerName, now);
  }

  private consider(turn: Turn, speakerName: string, now: number): void {
    if (!this.enabled || this.busy || this.llm.headroom() < 0.3 || !this.gate.admit(turn, now)) return;
    this.busy = true;
    this.ask(`${speakerName}: "${turn.text}"`)
      .then((i) => i && this.onProposal(i))
      .catch((e) => this.onError(e as Error))
      .finally(() => {
        this.busy = false;
      });
  }

  private async ask(latest: string): Promise<Interjection | null> {
    const raw = await collect(
      this.llm.stream(interjectionMessages(this.context(), latest), { tier: 'fast', json: true, maxTokens: 300 }),
    );
    let verdict: z.infer<typeof Verdict>;
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.speak !== true) return null;
      verdict = Verdict.parse(parsed);
    } catch {
      return null; // An answer we cannot read is a "no".
    }
    return { urgency: verdict.urgency, reason: verdict.reason, say: verdict.say };
  }
}
