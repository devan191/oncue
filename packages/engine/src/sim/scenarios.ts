import type { Participant } from '../types.ts';
import { STRESS_SCENARIOS } from './scenarios-stress.ts';
import { VALIDATION_SCENARIOS } from './scenarios-validation.ts';
import type { Scenario } from './types.ts';

export const CAST: Record<'priya' | 'arjun' | 'meera' | 'kabir' | 'sana', Participant> = {
  priya: { id: 'priya', name: 'Priya' },
  arjun: { id: 'arjun', name: 'Arjun' },
  meera: { id: 'meera', name: 'Meera' },
  kabir: { id: 'kabir', name: 'Kabir' },
  sana: { id: 'sana', name: 'Sana' },
};
const { priya, arjun, meera, kabir, sana } = CAST;

/** The set the engine was developed against. */
export const DEV_SCENARIOS: Scenario[] = [
  {
    id: 'standup-delegate',
    title: 'Standup on your behalf',
    challenge: 'Five people, one facilitator. The agent answers for Dhruv and stays out of everyone else’s turn.',
    agent: { agentName: 'Nova', aliases: ['Dhruv'], proactivity: 'quiet' },
    participants: [priya, arjun, meera, kabir, sana],
    lines: [
      {
        speaker: 'priya',
        text: "Morning everyone, let's get started. Arjun, do you want to go first?",
        expect: 'silent',
      },
      {
        speaker: 'arjun',
        text: 'Sure. Yesterday I finished the payments retry logic, [500] and today I am writing tests for it. No blockers.',
        expect: 'silent',
      },
      { speaker: 'priya', text: 'Great. Meera?', expect: 'silent' },
      {
        speaker: 'meera',
        text: 'I am still on the onboarding screens. I need the final copy from Kabir.',
        expect: 'silent',
      },
      { speaker: 'kabir', text: 'You will have it by lunch.', expect: 'silent' },
      { speaker: 'priya', text: "Dhruv, what's your update?", expect: 'reply', when: { after: 'prev', gap: 500 } },
      {
        speaker: 'sana',
        text: 'Is that on staging already?',
        expect: 'reply',
        when: { after: 'agent_done', gap: 500 },
      },
      {
        speaker: 'priya',
        text: 'Perfect. Sana, over to you.',
        expect: 'silent',
        when: { after: 'agent_done', gap: 500 },
      },
      { speaker: 'sana', text: 'I am reviewing the security report, nothing blocking.', expect: 'silent' },
    ],
    replies: [
      'Hi, this is Nova speaking for Dhruv. He merged the search index yesterday, and today he is on ranking. No blockers.',
      'Yes, it went to staging last night.',
    ],
  },
  {
    id: 'talked-about',
    title: 'Talked about, not talked to',
    challenge: 'The agent’s name comes up three times. Only one of them is a question for it.',
    agent: { proactivity: 'quiet' },
    participants: [priya, arjun, meera],
    lines: [
      { speaker: 'priya', text: 'I went through the notes that Nova took yesterday.', expect: 'silent' },
      { speaker: 'arjun', text: 'Nova said the migration would take two days, right?', expect: 'silent' },
      { speaker: 'meera', text: 'Something like that, yeah. I would double check.', expect: 'silent' },
      { speaker: 'arjun', text: 'Nova, how long did you estimate for the migration?', expect: 'reply' },
    ],
    replies: ['Two days, plus half a day to backfill.'],
  },
  {
    id: 'backchannel',
    title: '“Mm-hmm” is not an interruption',
    challenge: 'People make listening noises while the agent talks. A one-to-one bot stops dead every time.',
    agent: {},
    participants: [priya, arjun, meera],
    lines: [
      { speaker: 'priya', text: 'Nova, can you summarise what we agreed on Monday?', expect: 'reply' },
      { speaker: 'arjun', text: 'mm-hmm', when: { after: 'agent_start', gap: 1500 }, yieldTo: false },
      { speaker: 'meera', text: 'yeah, right', when: { after: 'prev', gap: 1400 }, yieldTo: false },
      {
        speaker: 'priya',
        text: 'Great, that matches my notes.',
        when: { after: 'agent_done', gap: 400 },
        expect: 'silent',
      },
    ],
    replies: [
      'We agreed on three things. The beta goes to twenty customers, pricing stays the same until March, and Kabir owns the launch email. We also pushed the mobile work to next quarter.',
    ],
  },
  {
    id: 'barge-in',
    title: 'Cut off by someone else',
    challenge: 'Priya asks, but Arjun interrupts. The agent has to stop for anyone, then answer the new question.',
    agent: {},
    participants: [priya, arjun, meera],
    lines: [
      { speaker: 'priya', text: 'Nova, walk us through the rollout plan.', expect: 'reply' },
      {
        speaker: 'arjun',
        text: 'Sorry, before that, which region goes first?',
        when: { after: 'agent_start', gap: 2200 },
        yieldTo: true,
        expect: 'reply',
      },
      { speaker: 'priya', text: 'Makes sense, thanks.', when: { after: 'agent_done', gap: 500 }, expect: 'silent' },
    ],
    replies: [
      'We start with internal users on Monday, then five percent of traffic on Wednesday, and then we watch error rates for two days before going to half.',
      'Mumbai goes first, then Singapore.',
    ],
  },
  {
    id: 'stop-phrase',
    title: '“Hold on” means now',
    challenge: 'Two words are enough to take the floor back, with no waiting for a full sentence.',
    agent: {},
    participants: [priya, kabir],
    lines: [
      { speaker: 'kabir', text: 'Nova, read out the open bugs.', expect: 'reply' },
      { speaker: 'priya', text: 'hold on', when: { after: 'agent_start', gap: 1800 }, yieldTo: true, expect: 'silent' },
      {
        speaker: 'priya',
        text: 'Kabir, can you share your screen first?',
        when: { after: 'prev', gap: 700 },
        expect: 'silent',
      },
    ],
    replies: [
      'There are nine open bugs. The first is a crash on login for Android twelve, the second is a missing translation, the third is a slow query on the reports page.',
    ],
  },
  {
    id: 'thinking-pause',
    title: 'Pausing to think',
    challenge: 'A long mid-sentence pause. Answering at the pause would cut Meera off.',
    agent: {},
    participants: [priya, meera, sana],
    lines: [
      {
        speaker: 'meera',
        text: 'Nova, could you check whether the [900] um [700] the invoice export is in this release?',
        expect: 'reply',
      },
      {
        speaker: 'sana',
        text: 'Nice, I can tell the client then.',
        when: { after: 'agent_done', gap: 600 },
        expect: 'silent',
      },
    ],
    replies: ['Yes, invoice export is in this release.'],
  },
  {
    id: 'open-question-taken',
    title: 'Letting a person answer',
    challenge: 'An open question the agent could answer, but a colleague gets there first.',
    agent: { proactivity: 'balanced' },
    participants: [priya, arjun, meera],
    lines: [
      { speaker: 'priya', text: 'Does anyone know when the design review is?', expect: 'silent' },
      {
        speaker: 'arjun',
        text: 'I think it is on Thursday at four.',
        when: { after: 'prev', gap: 1300 },
        expect: 'silent',
      },
      { speaker: 'priya', text: 'Cool, thanks Arjun.', expect: 'silent' },
    ],
    replies: ['It is on Thursday at four.'],
  },
  {
    id: 'open-question-dropped',
    title: 'Nobody answers',
    challenge: 'The same kind of question, met with silence. Now the agent should help.',
    agent: { proactivity: 'balanced' },
    participants: [priya, arjun, meera],
    lines: [
      { speaker: 'priya', text: 'Does anyone remember which version we shipped to Acme?', expect: 'reply' },
      { speaker: 'priya', text: 'Ah okay, good.', when: { after: 'agent_done', gap: 500 }, expect: 'silent' },
    ],
    replies: ['It was two point four, on the third of December.'],
  },
  {
    id: 'two-askers',
    title: 'Two people ask at once',
    challenge: 'Overlapping questions from two people. One combined answer beats two clashing ones.',
    agent: {},
    participants: [priya, arjun, kabir],
    lines: [
      { speaker: 'priya', text: 'Nova, who is on call this weekend?', expect: 'reply' },
      {
        speaker: 'arjun',
        text: 'Nova, and is the runbook up to date?',
        when: { after: 'prev', gap: -500 },
        expect: 'reply',
      },
    ],
    replies: ['Kabir is on call this weekend, and yes, the runbook was updated on Tuesday.'],
  },
  {
    id: 'hand-off',
    title: 'Waiting for a gap',
    challenge: 'Someone starts talking while the agent is thinking. It raises its hand instead of talking over them.',
    agent: {},
    participants: [priya, arjun, meera],
    lines: [
      { speaker: 'priya', text: 'Nova, what was the conversion rate last week?', expect: 'reply' },
      {
        speaker: 'meera',
        text: 'While it looks that up, I moved the client call to three so Kabir can join us.',
        when: { after: 'prev', gap: 500 },
        expect: 'silent',
      },
    ],
    replies: ['Conversion was four point two percent, up from three point eight.'],
  },
  {
    id: 'critical-interruption',
    title: 'Interrupting for a good reason',
    challenge: 'The team is about to act on a wrong date. With interruptions allowed, the agent cuts in.',
    agent: { proactivity: 'active', canInterrupt: true },
    participants: [priya, arjun, kabir],
    lines: [
      {
        speaker: 'kabir',
        text: 'So the plan is that we announce the launch on Friday, and I will send the press release tonight, and then we open the signups, and the partner emails go out right after that, and the sales team starts calling the waitlist the same afternoon so everything lands together.',
        expect: 'silent',
      },
      {
        speaker: 'priya',
        text: 'Oh wow, good catch. Kabir, hold the press release.',
        when: { after: 'agent_done', gap: 500 },
        expect: 'silent',
      },
    ],
    replies: ['Okay.'],
    interjections: [
      {
        onText: 'launch on Friday',
        urgency: 'critical',
        reason: 'launch moved to Monday, press release would be wrong',
        reply: 'Sorry to cut in. Legal moved the launch to Monday, so the press release should not go out tonight.',
      },
    ],
  },
  {
    id: 'retraction',
    title: '“Never mind”',
    challenge: 'The question is withdrawn while the agent is still preparing the answer.',
    agent: {},
    participants: [priya, arjun],
    lines: [
      { speaker: 'arjun', text: 'Nova, can you pull up the Q3 numbers?', expect: 'silent' },
      { speaker: 'arjun', text: 'Oh, never mind, found them.', when: { after: 'prev', gap: 650 }, expect: 'silent' },
      { speaker: 'priya', text: 'Okay, let us look at them together.', expect: 'silent' },
    ],
    replies: ['Third quarter revenue was two million.'],
  },
  {
    id: 'cough',
    title: 'A cough and a chair',
    challenge: 'Loud noises while the agent speaks. It may pause, but must carry on.',
    agent: {},
    participants: [priya, sana],
    lines: [
      { speaker: 'sana', text: 'Nova, what is left on the checklist?', expect: 'reply' },
      { speaker: 'priya', text: '', noiseMs: 400, when: { after: 'agent_start', gap: 1200 }, yieldTo: false },
      { speaker: 'priya', text: '', noiseMs: 1300, when: { after: 'prev', gap: 1200 }, yieldTo: false },
    ],
    replies: [
      'Three items are left. The data export, the rollback drill, and a final check of the billing emails before we switch everybody over next week.',
    ],
  },
  {
    id: 'follow-up',
    title: 'Follow-up without the name',
    challenge: 'Priya keeps talking to the agent without saying its name, then turns to Arjun.',
    agent: {},
    participants: [priya, arjun, meera],
    lines: [
      { speaker: 'priya', text: 'Nova, when does the trial end for Acme?', expect: 'reply' },
      { speaker: 'priya', text: 'And can we extend it?', when: { after: 'agent_done', gap: 600 }, expect: 'reply' },
      {
        speaker: 'priya',
        text: 'Arjun, can you set that up?',
        when: { after: 'agent_done', gap: 600 },
        expect: 'silent',
      },
      { speaker: 'arjun', text: 'On it.', expect: 'silent' },
    ],
    replies: ['It ends on the twentieth.', 'Yes, once, by up to fourteen days.'],
  },
];

export const SCENARIOS: Scenario[] = [...DEV_SCENARIOS, ...VALIDATION_SCENARIOS, ...STRESS_SCENARIOS];
export { STRESS_SCENARIOS, VALIDATION_SCENARIOS };
