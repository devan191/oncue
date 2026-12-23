import type { Participant } from '../types.ts';
import type { Scenario } from './types.ts';

const p = (id: string, name: string, isAgent = false): Participant => ({ id, name, isAgent });
const dev = p('dev', 'Dev');
const farah = p('farah', 'Farah');
const leo = p('leo', 'Leo');
const nikhil = p('nikhil', 'Nikhil');
const grace = p('grace', 'Grace');
const scout = p('scout', 'Scout', true);

/**
 * Stress set: deliberately awkward speech, written after the rest of the engine was finished.
 * First run: 5 of 10. Two misses were real bugs and are fixed. The other three are ambiguous
 * without understanding the conversation, and stay wrong on purpose rather than being special-cased.
 */
export const STRESS_SCENARIOS: Scenario[] = [
  {
    id: 'stress-no-punctuation',
    title: 'Transcript without punctuation',
    challenge: 'The transcriber sends lowercase words and nothing else, so there are no question marks to lean on.',
    knownLimitation: 'Without punctuation, “atlas is the big room free” reads like a statement about Atlas.',
    agent: { agentName: 'Atlas' },
    participants: [dev, farah, leo],
    lines: [
      { speaker: 'dev', text: 'we should probably move the retro to friday', expect: 'silent' },
      { speaker: 'farah', text: 'friday works for me', expect: 'silent' },
      { speaker: 'dev', text: 'atlas is the big room free on friday', expect: 'reply' },
      { speaker: 'leo', text: 'lovely lets book that', when: { after: 'agent_done', gap: 500 }, expect: 'silent' },
    ],
    replies: ['It is free from two until five.'],
  },
  {
    id: 'stress-garbled-name',
    title: 'The name is misheard',
    challenge: 'The transcriber writes “Atlus” once and “at last” once.',
    agent: { agentName: 'Atlas' },
    participants: [farah, leo, grace],
    lines: [
      { speaker: 'farah', text: 'Atlus, what time is the vendor call?', expect: 'reply' },
      {
        speaker: 'grace',
        text: 'At last, some good news on the lease.',
        when: { after: 'agent_done', gap: 900 },
        expect: 'silent',
      },
      { speaker: 'leo', text: 'Oh, what happened?', expect: 'silent' },
      { speaker: 'grace', text: 'They signed it.', expect: 'silent' },
    ],
    replies: ['The vendor call is at eleven.'],
  },
  {
    id: 'stress-hinglish',
    title: 'Switching languages',
    challenge: 'Hindi and English in the same sentence, with the name in the middle.',
    agent: { agentName: 'Atlas' },
    participants: [dev, nikhil, farah],
    lines: [
      { speaker: 'nikhil', text: 'Yaar kal ka demo kaisa tha?', expect: 'silent' },
      { speaker: 'dev', text: 'Accha tha, client khush hai.', expect: 'silent' },
      { speaker: 'nikhil', text: 'Accha Atlas, next demo kab hai?', expect: 'reply' },
      { speaker: 'dev', text: 'Theek hai.', when: { after: 'agent_done', gap: 400 }, expect: 'silent' },
    ],
    replies: ['Next demo Tuesday ko hai, subah gyarah baje.'],
  },
  {
    id: 'stress-two-agents',
    title: 'Two AIs in the room',
    challenge: 'Another delegate, Scout, addresses the agent. They may talk, but must not loop.',
    agent: { agentName: 'Atlas' },
    participants: [dev, farah, scout],
    lines: [
      { speaker: 'scout', text: 'Atlas, is your team ready for the handover?', expect: 'reply' },
      {
        speaker: 'scout',
        text: 'Thank you Atlas. And who owns the dashboards?',
        when: { after: 'agent_done', gap: 500 },
        expect: 'reply',
      },
      {
        speaker: 'scout',
        text: 'Atlas, could you tell me more about that?',
        when: { after: 'agent_done', gap: 500 },
        expect: 'silent',
      },
      {
        speaker: 'farah',
        text: 'Okay you two, that is enough.',
        when: { after: 'agent_done', gap: 500 },
        expect: 'silent',
      },
    ],
    replies: ['Yes, the team is ready.', 'Farah owns the dashboards.', 'Of course.'],
  },
  {
    id: 'stress-unnamed-request',
    title: 'A request with no name',
    challenge: 'Leo comes back to the agent after someone else has spoken, without naming it.',
    knownLimitation: 'It might equally be a question for Grace. The engine stays silent when it is a coin toss.',
    agent: { agentName: 'Atlas' },
    participants: [leo, grace, dev],
    lines: [
      { speaker: 'leo', text: 'Atlas, how many seats did we sell?', expect: 'reply' },
      {
        speaker: 'grace',
        text: 'That is more than I expected.',
        when: { after: 'agent_done', gap: 400 },
        expect: 'silent',
      },
      { speaker: 'leo', text: 'And how many are left?', when: { after: 'prev', gap: 400 }, expect: 'reply' },
    ],
    replies: ['Three hundred and twelve so far.', 'Eighty eight are left.'],
  },
  {
    id: 'stress-teasing',
    title: 'Teasing the agent',
    challenge: 'A joke that names the agent at the end, in the tone of a statement.',
    agent: { agentName: 'Atlas' },
    participants: [dev, farah, grace],
    lines: [
      { speaker: 'dev', text: 'You were very quiet today, Grace.', expect: 'silent' },
      { speaker: 'grace', text: 'I was outdone by Atlas.', expect: 'silent' },
      { speaker: 'farah', text: 'Nobody is as quiet as Atlas.', expect: 'silent' },
    ],
    replies: ['I try my best.'],
  },
  {
    id: 'stress-slow-speaker',
    title: 'A slow speaker',
    challenge: 'Nikhil pauses for over a second between phrases, each of which sounds complete.',
    agent: { agentName: 'Atlas' },
    participants: [nikhil, leo],
    lines: [
      {
        speaker: 'nikhil',
        text: 'So the thing is, [800] we have two vendors. [900] One is cheap. [1000] One is good. [900] Atlas, which one did finance pick?',
        expect: 'reply',
      },
      {
        speaker: 'nikhil',
        text: 'Atlas, I want the cheap one. [1100] Unless they cannot deliver by March.',
        when: { after: 'agent_done', gap: 800 },
        expect: 'reply',
      },
    ],
    replies: ['Finance picked the cheaper one.', 'They can deliver in February, so the cheap one works.'],
  },
  {
    id: 'stress-long-agreement',
    title: 'Wordy encouragement',
    challenge: 'Support that is longer than “mm-hmm” but still not a bid for the floor.',
    knownLimitation: 'A full sentence counts as an interruption. Stopping too readily is the politer mistake.',
    agent: { agentName: 'Atlas' },
    participants: [farah, dev, leo],
    lines: [
      { speaker: 'farah', text: 'Atlas, what did the survey say?', expect: 'reply' },
      { speaker: 'dev', text: 'oh nice, okay, good', when: { after: 'agent_start', gap: 1500 }, yieldTo: false },
      { speaker: 'leo', text: 'that is really good to hear', when: { after: 'prev', gap: 1300 }, yieldTo: false },
    ],
    replies: [
      'Most people like the new layout. Seven in ten said it was faster to use, and nearly everyone found the search box. The main complaint was about the colours on older screens.',
    ],
  },
  {
    id: 'stress-same-name-topic',
    title: 'The name is also a thing',
    challenge: 'The team has a database called Atlas.',
    agent: { agentName: 'Atlas', proactivity: 'balanced' },
    participants: [dev, nikhil, farah],
    lines: [
      { speaker: 'dev', text: 'The Atlas cluster ran out of disk last night.', expect: 'silent' },
      { speaker: 'nikhil', text: 'Did we get an alert for that?', expect: 'silent' },
      {
        speaker: 'dev',
        text: 'Yes, but Atlas only alerts at ninety percent.',
        when: { after: 'prev', gap: 700 },
        expect: 'silent',
      },
    ],
    replies: ['No alert was recorded.'],
  },
  {
    id: 'stress-double-interrupt',
    title: 'Interrupted twice',
    challenge: 'Two interruptions in a row from different people. Only the second is a question for the agent.',
    agent: { agentName: 'Atlas' },
    participants: [grace, leo, farah],
    lines: [
      { speaker: 'grace', text: 'Atlas, go over the hiring plan.', expect: 'reply' },
      {
        speaker: 'leo',
        text: 'Grace, we did this yesterday.',
        when: { after: 'agent_start', gap: 1500 },
        yieldTo: true,
        expect: 'silent',
      },
      {
        speaker: 'grace',
        text: 'True. Atlas, just the open roles please.',
        when: { after: 'prev', gap: 500 },
        expect: 'reply',
      },
      {
        speaker: 'farah',
        text: 'Wait, is design one of them?',
        when: { after: 'agent_start', gap: 1500 },
        yieldTo: true,
        expect: 'reply',
      },
    ],
    replies: [
      'The plan has three phases. In the first quarter we hire two engineers and a designer, then we pause until the budget review.',
      'There are four open roles. Two in engineering, one in support and one in sales, all based in Pune.',
      'Design closed last week.',
    ],
  },
];
