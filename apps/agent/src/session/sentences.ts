const ABBREVIATION = /\b(mr|mrs|ms|dr|st|vs|etc|e\.g|i\.e|no|approx|inc|ltd)\.$/i;

/**
 * Cuts a token stream into speakable pieces. The first piece may end at a comma, because hearing
 * something early matters more than perfect intonation; later ones wait for a full sentence.
 */
export class SentenceSplitter {
  private buffer = '';
  private first = true;

  push(piece: string): string[] {
    this.buffer += piece;
    const out: string[] = [];
    for (let cut = this.findCut(); cut > 0; cut = this.findCut()) {
      const text = speakable(this.buffer.slice(0, cut));
      this.buffer = this.buffer.slice(cut);
      if (text) {
        out.push(text);
        this.first = false;
      }
    }
    return out;
  }

  flush(): string[] {
    const text = speakable(this.buffer);
    this.buffer = '';
    return text ? [text] : [];
  }

  private findCut(): number {
    // Needs the character after the mark, so "2.5" and "example.com" stay whole.
    for (const m of this.buffer.matchAll(/[.!?…।]+["')\]]*(?=\s)|\n+/g)) {
      const end = m.index + m[0].length;
      const head = this.buffer.slice(0, end);
      if (!ABBREVIATION.test(head) && head.trim().length >= 2) return end;
    }
    if (this.first) {
      const comma = this.buffer.search(/[,;:—](?=\s)/);
      if (comma >= 24) return comma + 1;
    }
    if (this.buffer.length > 280) return this.buffer.lastIndexOf(' ', 280) + 1;
    return -1;
  }
}

/** Models drift into markdown; nobody wants to hear "asterisk asterisk". */
export function speakable(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>|~]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}
