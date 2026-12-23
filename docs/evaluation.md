# Evaluation

## Method

A conversation is a script of who says what and when, including overlaps, coughs and pauses. The simulator plays it in virtual time with realistic delays for voice detection, transcription and the model. People in it _react_: they wait for the agent, or talk over it. Each line is marked as meant for the agent or not, and each overlap as a real interruption or not.

Two simpler bots get the same conversations:

- **One-to-one bot**: every half-second pause is its turn, and every sound stops it.
- **Wake-word bot**: the same, but it answers only sentences containing its name.

Run it with `pnpm bench`. Each conversation is played 25 times with different timing.

## Results

| Set              |                                | OnCue  | Wake-word bot | One-to-one bot |
| ---------------- | ------------------------------ | ------ | ------------- | -------------- |
| Development (14) | Conversations with no mistakes | **14** | 4             | 0              |
|                  | Answered when asked            | 100%   | 53%           | 81%            |
|                  | Spoke when it should not have  | 0%     | 7%            | 78%            |
| Validation (12)  | Conversations with no mistakes | **12** | 6             | 1              |
|                  | Answered when asked            | 100%   | 77%           | 85%            |
|                  | Spoke when it should not have  | 0%     | 11%           | 75%            |
| Stress (10)      | Conversations with no mistakes | **7**  | 3             | 2              |
|                  | Answered when asked            | 85%    | 77%           | 78%            |
|                  | Spoke when it should not have  | 0%     | 26%           | 84%            |

The price is speed of stopping. The simpler bots fall silent 60 ms after _any_ sound. OnCue lowers its voice after 180 ms and is silent after about 760 ms, because it first checks that it is really being interrupted.

## How far to trust this

Less than the 100% suggests.

- **Every set has influenced the engine.** The first 14 conversations were used to build it. The validation set was written before the engine first ran and scored 10 of 12 on that run; both misses led to fixes. The stress set was written last and scored **5 of 10** on its first run. Two misses were bugs and were fixed. That first-run 5 of 10, on deliberately awkward speech, is the most honest number here.
- **The same author wrote the scripts and the engine**, so they share blind spots.
- **Transcripts are nearly clean.** Real transcription garbles names more often.
- **Delays are assumed** (750 ms to first audio), not measured from a provider.

## What it gets wrong

These three stay in the suite, and a test checks that they still fail, so that a later improvement is noticed:

1. _"atlas is the big room free on friday"_, with no punctuation. It reads like a statement about Atlas.
2. _"And how many are left?"_, asked of the agent after somebody else has spoken. It could be for either, and the engine stays silent when unsure.
3. _"that is really good to hear"_, said over the agent in encouragement. A full sentence counts as an interruption.

All three would need an understanding of the conversation, not better rules. A small local classifier, trained on real meetings and used only when the rules are unsure, is the obvious next step.

## Measured on real calls

`pnpm e2e:livekit` runs three participants and the agent on a LiveKit server on one machine, with recorded speech, real WebRTC audio and real voice detection. Over five runs:

|                                       |               |
| ------------------------------------- | ------------- |
| End of question to hearing the answer | 394 to 564 ms |
| Start of interruption to silence      | 444 to 495 ms |
| Moving a live call to another worker  | 117 to 195 ms |

The AI services are scripted in this test: about 150 ms for transcription and 70 ms for model and voice together. So these numbers show the overhead of everything _around_ the AI services. With real ones, add their delay. The agent reports the true figure for each answer in the call and at `/metrics`.

## Beyond scripts

- 2,000 random event storms check promises that must always hold: never start over somebody, never speak while muted, never have two replies at once.
- The queue is tested on real Postgres with 40 workers competing for 12 jobs.
