import type { AgentSettings } from '@interject/contracts';

/** Capitalised for other reasons than being a name. */
const ORDINARY = new Set(
  'I AI OK Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December'.split(
    ' ',
  ),
);

/** Names of people, products and projects in ordinary text: what a transcriber cannot know. */
export function properNames(text: string): string[] {
  const found = new Set<string>();
  // Capitals or digits inside a word: LiveKit, GPT-5, Q3, API.
  for (const [w] of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}.&+#-]*[\p{L}\p{N}]/gu)) {
    if (/\p{L}/u.test(w) && /.\p{Lu}|^\p{Lu}+[\p{N}-]|\p{Ll}\p{N}/u.test(w)) found.add(w);
  }
  // One or more capitalised words, but not at the start of a sentence, where every word is.
  for (const [, name] of text.matchAll(
    /(?<=[\p{Ll}\p{N},;:(]\s)(\p{Lu}\p{Ll}+(?:\s\p{Lu}\p{Ll}+){0,2})(?![\p{L}\p{N}])/gu,
  )) {
    found.add(name as string);
  }
  return [...found].filter((w) => !ORDINARY.has(w));
}

/** What the transcriber should expect to hear in this meeting. */
export function listenFor(
  settings: AgentSettings,
  title: string,
  people: string[],
): { keyterms: string[]; context: string } {
  const { brief } = settings;
  const own = settings.vocabulary ?? [];
  const written = properNames([title, brief.update, brief.context].join('\n'));
  const names = [settings.name, settings.principalName, ...people];
  // The person's own list comes before guesses, in case there are too many.
  const seen = new Set<string>();
  const keyterms = [...names, ...own, ...written.slice(0, 40)]
    .map((t) => t.replace(/\s+/g, ' ').trim())
    .filter((t) => t.length > 1 && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));

  // Sentences, not a list: that is what the model was made for.
  const present = [...new Set(people)].filter(Boolean);
  const about = [brief.update, brief.context].join(' ').replace(/\s+/g, ' ').trim();
  const context = [
    `A work video call called "${title}".`,
    present.length > 0 ? `In the call are ${present.join(', ')} and an AI assistant named ${settings.name}.` : '',
    about
      ? `They may talk about this: ${about.length > 400 ? `${about.slice(0, 400).replace(/\s\S*$/, '')}…` : about}`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { keyterms: keyterms.slice(0, 100), context };
}
