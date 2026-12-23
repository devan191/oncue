/** Splits "I think [600] we should wait" into speech and pauses. */
export function parseLine(line: string): Array<{ text: string; pause: 0 } | { text: ''; pause: number }> {
  return line
    .split(/(\[\d+\])/)
    .map((part) => {
      const m = /^\[(\d+)\]$/.exec(part);
      return m ? { text: '' as const, pause: Number(m[1]) } : { text: part.trim(), pause: 0 as const };
    })
    .filter((p) => p.pause > 0 || p.text !== '');
}

/** mulberry32: small, fast and good enough for jitter. */
export function makeRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
