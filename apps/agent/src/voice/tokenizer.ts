/**
 * Splits text into the pieces the voice model was trained on: the split with the highest total score wins
 * (a unigram model, as in SentencePiece).
 */
export class Tokenizer {
  private readonly longest: number;
  private readonly bytes: number[];

  constructor(
    private readonly vocabulary: Record<string, number>,
    private readonly scores: Record<string, number>,
  ) {
    this.longest = Math.max(...Object.keys(vocabulary).map((k) => [...k].length));
    this.bytes = Array.from(
      { length: 256 },
      (_, b) => vocabulary[`<0x${b.toString(16).toUpperCase().padStart(2, '0')}>`] ?? 0,
    );
  }

  encode(text: string): number[] {
    const chars = [...`▁${text.trim().replace(/\s+/g, '▁')}`];
    const best: Array<{ score: number; from: number; ids: number[] }> = [{ score: 0, from: -1, ids: [] }];
    for (let end = 1; end <= chars.length; end++) {
      let top = { score: Number.NEGATIVE_INFINITY, from: -1, ids: [] as number[] };
      for (let start = Math.max(0, end - this.longest); start < end; start++) {
        const before = best[start] as (typeof best)[number];
        const piece = chars.slice(start, end).join('');
        const id = this.vocabulary[piece];
        if (id !== undefined) {
          const score = before.score + (this.scores[piece] ?? -20);
          if (score > top.score) top = { score, from: start, ids: [id] };
        } else if (end - start === 1) {
          // An unknown character is spelled out in bytes. Better than any other split only if there is none.
          const score = before.score - 100;
          if (score > top.score) {
            top = { score, from: start, ids: [...new TextEncoder().encode(piece)].map((b) => this.bytes[b] as number) };
          }
        }
      }
      best.push(top);
    }
    const out: number[][] = [];
    for (let at = chars.length; at > 0; at = (best[at] as (typeof best)[number]).from) {
      out.push((best[at] as (typeof best)[number]).ids);
    }
    return out.reverse().flat();
  }
}

/** The model expects a sentence: a capital at the start and a mark at the end. */
export function prepare(text: string): string {
  const clean = text
    .normalize('NFC')
    // Quotes, dashes and dots it never saw in training make it stumble.
    .replace(/[“”„«»]/g, '"')
    .replace(/[‘’‚]/g, "'")
    .replace(/\s*[–—]\s*/g, ', ')
    .replace(/…/g, '...')
    .replace(/[*_#`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const ended = /[\p{L}\p{N}]$/u.test(clean) ? `${clean}.` : clean;
  return ended.charAt(0).toUpperCase() + ended.slice(1);
}
