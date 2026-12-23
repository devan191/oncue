import type { Participant } from '../types.ts';
import type { Scenario } from './types.ts';

const p = (id: string, name: string): Participant => ({ id, name });
const ravi = p('ravi', 'Ravi');
const ines = p('ines', 'Ines');
const tom = p('tom', 'Tom');
const lakshmi = p('lakshmi', 'Lakshmi');
const omar = p('omar', 'Omar');
const jo = p('jo', 'Jo');

/**
 * Validation set. Written before the engine first ran. The first run got 10 of 12 right; the two
 * misses ("Thanks Iris" and "No, I meant…") led to general fixes, so it no longer counts as held out.
 */
export const VALIDATION_SCENARIOS: Scenario[] = [
  {
    id: 'ho-incident',
    title: 'Incident call',
    challenge: 'Fast, clipped talk between engineers, with one question for the agent in the middle.',
    agent: { agentName: 'Iris', proactivity: 'quiet' },
    participants: [ravi, ines, tom, lakshmi],
    lines: [
      { speaker: 'ravi', text: 'Error rate is at twelve percent and climbing.', expect: 'silent' },
      { speaker: 'ines', text: 'Is it the new build?', when: { after: 'prev', gap: 150 }, expect: 'silent' },
      {
        speaker: 'tom',
        text: 'Looks like it. Started right after the deploy.',
        when: { after: 'prev', gap: 100 },
        expect: 'silent',
      },
      {
        speaker: 'lakshmi',
        text: 'Iris, what changed in that deploy?',
        when: { after: 'prev', gap: 200 },
        expect: 'reply',
      },
      { speaker: 'ravi', text: 'Okay roll it back.', when: { after: 'agent_done', gap: 200 }, expect: 'silent' },
      { speaker: 'tom', text: 'Rolling back now.', when: { after: 'prev', gap: 200 }, expect: 'silent' },
    ],
    replies: ['Two changes: a new connection pool size and the cache library upgrade.'],
  },
  {
    id: 'ho-name-at-end',
    title: 'Name at the end',
    challenge: 'The only clue that it was for the agent arrives as the last word.',
    agent: { agentName: 'Iris' },
    participants: [ines, omar, jo],
    lines: [
      { speaker: 'omar', text: 'The numbers look a bit odd to me this month.', expect: 'silent' },
      { speaker: 'ines', text: 'What do you make of them, Iris?', expect: 'reply' },
      { speaker: 'omar', text: 'That explains it.', when: { after: 'agent_done', gap: 400 }, expect: 'silent' },
    ],
    replies: ['Refunds from November were booked late, so December looks worse than it is.'],
  },
  {
    id: 'ho-relayed',
    title: '“Let’s ask Iris”',
    challenge: 'Not spoken to directly, but clearly wanted.',
    agent: { agentName: 'Iris' },
    participants: [ravi, jo, tom],
    lines: [
      { speaker: 'jo', text: 'I do not remember the exact limit.', expect: 'silent' },
      { speaker: 'ravi', text: "Let's ask Iris. What is the upload limit?", expect: 'reply' },
    ],
    replies: ['Fifty megabytes per file.'],
  },
  {
    id: 'ho-asked-yesterday',
    title: '“I asked Iris yesterday”',
    challenge: 'Nearly the same words as a request, but it is a story about the past.',
    agent: { agentName: 'Iris' },
    participants: [ravi, jo, tom],
    lines: [
      { speaker: 'jo', text: 'I asked Iris yesterday and the limit is fifty megabytes.', expect: 'silent' },
      { speaker: 'tom', text: 'That seems low to me.', expect: 'silent' },
      { speaker: 'ravi', text: 'We can raise it with Iris later, let us move on.', expect: 'silent' },
    ],
    replies: ['Fifty megabytes.'],
  },
  {
    id: 'ho-agent-asks',
    title: 'The agent asks back',
    challenge: 'A bare “the second one” is for the agent, because it asked.',
    agent: { agentName: 'Iris' },
    participants: [lakshmi, omar, jo],
    lines: [
      { speaker: 'lakshmi', text: 'Iris, can you cancel the booking?', expect: 'reply' },
      { speaker: 'lakshmi', text: 'The second one.', when: { after: 'agent_done', gap: 800 }, expect: 'reply' },
      {
        speaker: 'omar',
        text: 'Lakshmi, was that the hotel?',
        when: { after: 'agent_done', gap: 500 },
        expect: 'silent',
      },
      { speaker: 'lakshmi', text: 'Yes, the one near the airport.', expect: 'silent' },
    ],
    replies: ['There are two. The fifth or the twelfth?', 'Done, the twelfth is cancelled.'],
  },
  {
    id: 'ho-side-talk',
    title: 'Side conversation over the answer',
    challenge: 'Two people start their own discussion while the agent talks. It should give them the floor.',
    agent: { agentName: 'Iris' },
    participants: [ravi, ines, tom, omar],
    lines: [
      { speaker: 'tom', text: 'Iris, give us the full list of suppliers.', expect: 'reply' },
      {
        speaker: 'ravi',
        text: 'Ines, did you send the contract to the Pune office?',
        when: { after: 'agent_start', gap: 2500 },
        yieldTo: true,
        expect: 'silent',
      },
      { speaker: 'ines', text: 'Yes, they signed it this morning.', expect: 'silent' },
    ],
    replies: [
      'We have eleven suppliers. Starting in the north, there is Verma Textiles, Kohli and Sons, and Delhi Packaging. In the south we have Coastal Foods, and Bright Logistics.',
    ],
  },
  {
    id: 'ho-laughter',
    title: 'The room laughs',
    challenge: 'Several microphones pick up laughter at once while the agent is speaking.',
    agent: { agentName: 'Iris' },
    participants: [ravi, ines, jo],
    lines: [
      { speaker: 'jo', text: 'Iris, how did the demo go?', expect: 'reply' },
      { speaker: 'ravi', text: '', noiseMs: 800, when: { after: 'agent_start', gap: 1800 }, yieldTo: false },
      { speaker: 'ines', text: '', noiseMs: 1100, when: { after: 'prev', gap: -500 }, yieldTo: false },
    ],
    replies: [
      'The projector failed twice and the fire alarm went off, but they liked the product and asked for a quote by the end of the week.',
    ],
  },
  {
    id: 'ho-rambling',
    title: 'A long, winding request',
    challenge: 'Self-corrections and two pauses before the actual question lands.',
    agent: { agentName: 'Iris' },
    participants: [omar, lakshmi, tom],
    lines: [
      {
        speaker: 'omar',
        text: 'Iris, so I was looking at the roadmap and, [600] well, not the whole roadmap, just the part about reporting, [800] and I was wondering if we still plan to ship it in January?',
        expect: 'reply',
      },
      {
        speaker: 'lakshmi',
        text: 'Good, I was worried about that.',
        when: { after: 'agent_done', gap: 500 },
        expect: 'silent',
      },
    ],
    replies: ['Yes, reporting is still planned for the last week of January.'],
  },
  {
    id: 'ho-question-to-person',
    title: 'Questions for other people',
    challenge: 'Three questions in a row, none of them for the agent.',
    agent: { agentName: 'Iris', proactivity: 'active' },
    participants: [ravi, ines, tom],
    lines: [
      { speaker: 'ravi', text: 'Tom, are you free after this?', expect: 'silent' },
      { speaker: 'tom', text: 'For half an hour, why?', expect: 'silent' },
      { speaker: 'ravi', text: 'Could you look at my pull request?', expect: 'silent' },
      { speaker: 'tom', text: 'Sure, send me the link.', expect: 'silent' },
    ],
    replies: ['I can help with that.'],
  },
  {
    id: 'ho-correction',
    title: 'Corrected mid-answer',
    challenge: 'The agent misheard. The asker talks over it with the right question.',
    agent: { agentName: 'Iris' },
    participants: [ines, omar],
    lines: [
      { speaker: 'ines', text: 'Iris, what is the budget for travel?', expect: 'reply' },
      {
        speaker: 'ines',
        text: 'No, I meant travel for the whole team.',
        when: { after: 'agent_start', gap: 1600 },
        yieldTo: true,
        expect: 'reply',
      },
    ],
    replies: [
      'Your travel budget is forty thousand rupees this quarter, and you have used about half of it so far.',
      'For the whole team it is four lakh rupees.',
    ],
  },
  {
    id: 'ho-six-way',
    title: 'Six people, quick fire',
    challenge: 'Six speakers with overlaps. Two lines out of eight are for the agent.',
    agent: { agentName: 'Iris', proactivity: 'balanced' },
    participants: [ravi, ines, tom, lakshmi, omar, jo],
    lines: [
      { speaker: 'ravi', text: 'Are we okay with the venue?', expect: 'silent' },
      { speaker: 'ines', text: 'I like it.', when: { after: 'prev', gap: 200 }, expect: 'silent' },
      { speaker: 'tom', text: 'Same here.', when: { after: 'prev', gap: -200 }, expect: 'silent' },
      {
        speaker: 'lakshmi',
        text: 'It is a bit far from the station though.',
        when: { after: 'prev', gap: 150 },
        expect: 'silent',
      },
      {
        speaker: 'omar',
        text: 'Hey Iris, how far is it from the station?',
        when: { after: 'prev', gap: 300 },
        expect: 'reply',
      },
      { speaker: 'jo', text: 'That is walkable.', when: { after: 'agent_done', gap: 300 }, expect: 'silent' },
      { speaker: 'lakshmi', text: 'Not with luggage.', when: { after: 'prev', gap: 100 }, expect: 'silent' },
      {
        speaker: 'ravi',
        text: 'Iris, please book it for the ninth.',
        when: { after: 'prev', gap: 400 },
        expect: 'reply',
      },
    ],
    replies: ['About one and a half kilometres.', 'Booked for the ninth.'],
  },
  {
    id: 'ho-thanks',
    title: 'Thank you is not a question',
    challenge: 'Politeness right after an answer should not start another one.',
    agent: { agentName: 'Iris' },
    participants: [tom, jo, ines],
    lines: [
      { speaker: 'tom', text: 'Iris, remind me of the wifi password.', expect: 'reply' },
      { speaker: 'tom', text: 'Thanks Iris.', when: { after: 'agent_done', gap: 400 }, expect: 'silent' },
      { speaker: 'jo', text: 'Tom, you ask that every week.', expect: 'silent' },
    ],
    replies: ['It is on the card next to the printer.'],
  },
];
