import { words } from '@interject/engine';

/**
 * Laptop speakers leak. The agent's own voice, or a neighbour's, can come back through somebody's
 * microphone and look like new speech. Browsers cancel most of it; this catches the rest by text.
 */
export function overlapRatio(text: string, reference: string): number {
  const a = words(text);
  const b = words(reference);
  if (a.length < 3 || b.length === 0) return 0;
  const pairs = new Set(b.slice(1).map((w, i) => `${b[i]} ${w}`));
  const hits = a.slice(1).filter((w, i) => pairs.has(`${a[i]} ${w}`)).length;
  return hits / (a.length - 1);
}

interface Heard {
  speaker: string;
  text: string;
  at: number;
}

export class EchoGuard {
  private recent: Heard[] = [];
  private agent: { text: string; until: number } = { text: '', until: 0 };

  agentSaying(text: string, until: number): void {
    this.agent = { text, until };
  }

  /** Was this the agent's own voice coming back? */
  isAgentEcho(text: string, now: number): boolean {
    return now <= this.agent.until && overlapRatio(text, this.agent.text) >= 0.75;
  }

  /** Did another microphone in the same room just deliver the same words? */
  isCrosstalk(speaker: string, text: string, now: number): boolean {
    this.recent = this.recent.filter((h) => now - h.at < 2500);
    const twin = this.recent.find(
      (h) => h.speaker !== speaker && words(text).length >= 4 && overlapRatio(text, h.text) >= 0.8,
    );
    if (!twin) this.recent.push({ speaker, text, at: now });
    return twin !== undefined;
  }
}
