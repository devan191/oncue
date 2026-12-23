export interface Utterance {
  speakerId: string;
  speakerName: string;
  isAgent: boolean;
  text: string;
  startedAt: number;
  endedAt: number;
  interrupted: boolean;
  /** Typed into the chat instead of spoken. */
  viaChat?: boolean;
}

/** Roughly right for English and safe for a budget. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/** What was said, in a size a free-tier model can read: recent turns in full, older ones condensed. */
export class ConversationMemory {
  readonly all: Utterance[] = [];
  private condensed = '';
  private condensedUpTo = 0;

  add(u: Utterance): void {
    // Turns are committed when they end; a long one can finish after a short one that began later.
    let i = this.all.length;
    while (i > this.condensedUpTo && (this.all[i - 1] as Utterance).startedAt > u.startedAt) i--;
    this.all.splice(i, 0, u);
  }

  render(maxTokens: number): { earlier: string; recent: string } {
    const lines: string[] = [];
    let budget = maxTokens - estimateTokens(this.condensed);
    for (let i = this.all.length - 1; i >= 0; i--) {
      const line = renderLine(this.all[i] as Utterance);
      budget -= estimateTokens(line);
      if (budget < 0 && lines.length > 0) break;
      lines.unshift(line);
    }
    return { earlier: this.condensed, recent: lines.join('\n') };
  }

  /** Older turns that are due to be condensed, or null if it is not worth a model call yet. */
  backlog(keepRecent = 24, minBatch = 24): { text: string; upTo: number } | null {
    const upTo = this.all.length - keepRecent;
    if (upTo - this.condensedUpTo < minBatch) return null;
    const batch = this.all.slice(this.condensedUpTo, upTo).map(renderLine).join('\n');
    return { text: [this.condensed && `Notes so far: ${this.condensed}`, batch].filter(Boolean).join('\n\n'), upTo };
  }
  condense(summary: string, upTo: number): void {
    this.condensed = summary;
    this.condensedUpTo = upTo;
  }
}

export const renderLine = (u: Pick<Utterance, 'speakerName' | 'text' | 'interrupted' | 'viaChat'>) =>
  `${u.speakerName}${u.viaChat ? ' (in the chat)' : ''}: ${u.text}${u.interrupted ? ' [cut off]' : ''}`;
