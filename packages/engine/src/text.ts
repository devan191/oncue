/** Small, dependency-free text helpers shared by the classifiers. */

export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’]/g, "'")
    .split(/[^\p{L}\p{N}']+/u)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
}

export function normalize(text: string): string {
  return words(text).join(' ');
}

const BACKCHANNEL_WORDS = new Set(
  (
    'yeah yep yup yes ya uh huh uh-huh mm mmm mhm hmm hm mm-hmm ok okay right sure cool nice great good gotcha ' +
    'got it true totally exactly absolutely definitely indeed wow oh ah aha i see makes sense fair enough ' +
    'alright haan accha theek hai thanks thank you interesting perfect awesome um er'
  ).split(' '),
);

/** "yeah", "mm-hmm", "got it", "makes sense": encouragement, not a bid for the floor. */
export function isBackchannel(text: string): boolean {
  const w = words(text);
  return w.length > 0 && w.length <= 4 && w.every((x) => BACKCHANNEL_WORDS.has(x));
}

/** Words that could be a real interruption, i.e. not acknowledgement noise. */
export function contentWordCount(text: string): number {
  return words(text).filter((w) => !BACKCHANNEL_WORDS.has(w)).length;
}

const STOP_PATTERN =
  /\b(stop|hold on|hang on|wait|one sec(ond)?|let me (finish|stop you)|be quiet|shush|pause|shut up|excuse me|sorry to interrupt)\b/i;

export function isStopPhrase(text: string): boolean {
  return words(text).length <= 8 && STOP_PATTERN.test(text);
}

/** "hold on" on its own, as opposed to "wait, is design one of them?", which wants an answer. */
export function isBareStopPhrase(text: string): boolean {
  if (!isStopPhrase(text)) return false;
  return (
    contentWordCount(
      text.replace(new RegExp(STOP_PATTERN.source, 'gi'), ' ').replace(/\b(please|now|just|a|for|there)\b/gi, ' '),
    ) < 2
  );
}

const RETRACT_PATTERN =
  /\b(never ?mind|forget it|forget about it|don'?t worry about it|no need|scratch that|ignore that)\b/i;

export function isRetraction(text: string): boolean {
  return words(text).length <= 10 && RETRACT_PATTERN.test(text);
}

const TRAILING_INCOMPLETE = new Set(
  (
    'and or but so because if when while that which who the a an to of for with from in on at by as than then ' +
    'my your our their his her its is are was were be been i we they he she um uh er like about into ' +
    'can could would should will'
  ).split(' '),
);

export type Completeness = 'complete' | 'neutral' | 'incomplete';

/** Does this sound finished? Only lexical cues, so it costs nothing and runs on every partial. */
export function completeness(text: string): Completeness {
  const t = text.trim();
  if (!t) return 'neutral';
  if (/(\.\.\.|…|,|-|—|:)$/.test(t)) return 'incomplete';
  const w = words(t);
  const last = w[w.length - 1];
  // Transcribers often put a full stop after "so." or "and.", so the word outranks the punctuation.
  if (last && TRAILING_INCOMPLETE.has(last) && !t.endsWith('?')) return 'incomplete';
  if (/[.?!]["')\]]?$/.test(t)) return 'complete';
  return 'neutral';
}

const QUESTION_START =
  /^(so |and |but |ok |okay |well |hey |accha |aur )*(what|whats|what's|when|whens|when's|where|who|whos|who's|whose|why|how|hows|how's|which|kya|kab|kaise|kaisa|kaun|kahan|kyun|kyu|kitna|kitne|can|could|would|will|should|do|does|did|is|are|was|were|has|have|any)\b/i;

export function isQuestion(text: string): boolean {
  const t = text.trim();
  if (t.endsWith('?') || /\b(kya|kab|kaise|kaun|kahan|kyun|kitna|kitne)\b/i.test(t)) return true;
  const last =
    t
      .split(/(?<=[.!?])\s+/)
      .pop()
      ?.trim() ?? t;
  return QUESTION_START.test(last);
}

/** "does anyone know…", "what did we decide…": put to the room, not to one person. */
export function isOpenQuestion(text: string): boolean {
  if (!isQuestion(text)) return false;
  return /\b(any ?(one|body)( here| else)?|who knows|who remembers|some(one|body) (know|remind|remember|tell)|do we (know|have|remember)|did we|what did we|when did we|have we|are we|guys|folks|everyone|y'all)\b/i.test(
    text,
  );
}

/** "Thanks Nova" is still just thanks: judge small talk without the agent's name in it. */
export function withoutNames(text: string, names: string[]): string {
  const first = names.flatMap((n) => n.split(/\s+/));
  return words(text)
    .filter((w) => !first.some((n) => soundsLikeName(w, n)))
    .join(' ');
}

export function levenshtein(a: string, b: string, max = 3): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        (prev[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length] as number;
}

/** A rough sound key: consonant classes after the first letter, vowels dropped. */
export function soundKey(word: string): string {
  const w = word
    .toLowerCase()
    .replace(/ph/g, 'f')
    .replace(/[^a-z]/g, '');
  const classes: Record<string, string> = {
    b: '1',
    p: '1',
    f: '2',
    v: '2',
    w: '2',
    c: '3',
    k: '3',
    q: '3',
    g: '3',
    j: '4',
    s: '5',
    z: '5',
    x: '5',
    d: '6',
    t: '6',
    l: '7',
    m: '8',
    n: '8',
    r: '9',
  };
  let out = w[0] ?? '';
  for (const ch of w.slice(1)) {
    const c = classes[ch];
    if (c && !out.endsWith(c)) out += c;
  }
  return out;
}

const NEVER_A_NAME = new Set(
  'never over cover move now new know note none nose novel mover lover river every even maybe'.split(' '),
);

/** Does `word` sound like `name`? Tolerates the one-letter slips transcribers make. */
export function soundsLikeName(word: string, name: string): boolean {
  const w = word.toLowerCase().replace(/'s$/, '');
  const n = name.toLowerCase();
  if (w === n) return true;
  if (n.length < 4 || w.length < 4 || NEVER_A_NAME.has(w)) return false;
  return w[0] === n[0] && levenshtein(w, n, 1) <= 1 && soundKey(w) === soundKey(n);
}
