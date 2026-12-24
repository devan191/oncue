# Voices

When Nova stands in for somebody, it can speak with a copy of their voice. There are two ways to make it:

|                      | On the computer that runs the agent       | Online, with Fish Audio                                        |
| -------------------- | ----------------------------------------- | -------------------------------------------------------------- |
| Used when            | `pnpm voice:setup` was run. Always first  | It was not, and `FISH_API_KEY` is set                          |
| Recordings go to     | Nobody                                    | Fish Audio, with every sentence, only after a second agreement |
| Needs                | About 1 GB of memory and a processor core | A free key                                                     |
| Languages            | English                                   | Many, Hindi too                                                |
| Learns from meetings | If the person allows it                   | Never                                                          |

With neither, the settings page says that voices cannot be copied here, and records nothing. The rest of this page is about the first way, unless it says otherwise.

## From recording to speech

1. **Agreement.** Nothing is recorded before the person has agreed, and the first line they read out is that agreement.
2. **Recording.** Five short lines, as raw 24 kHz audio. The browser checks each one for loudness, distortion and noise.
3. **Making the copy** (`apps/agent/src/voice/fitting.ts`). The voice model needs one recording of up to 14 seconds, and _which_ 14 seconds matters. The agent builds several, lets each one speak, measures how much the result sounds like the person with a second model that tells speakers apart, and keeps the best. The present copy takes part as well and is replaced only by a clearly better one.
4. **Speaking** (`pocket.ts`). [Pocket TTS](https://arxiv.org/abs/2509.06926) has 100 million parameters and needs no graphics card. It runs in a process of its own, so that the call's audio never waits for it.

If the copy fails, starts too late or cannot keep up with real time, Nova's ordinary voice says the sentence. After the second time it takes over for the rest of the call.

## Online, for servers that are too small

`fish.ts` sends each sentence to [Fish Audio](https://fish.audio), together with up to 18 seconds of the lines the person read and their words. The recording is not registered as a voice there, so no copy waits in an account and there is nothing to delete later. What Fish Audio keeps of a request is governed by [their privacy policy](https://fish.audio/privacy/); the page that asks for agreement says that they may keep it and use it to improve their product.

The two agreements are separate on purpose. Somebody who agreed to a copy made on the server has not agreed to this, so the time of the second one is stored by itself (`voices.online_agreed_at`), and it is part of the database queries that hand out recordings: without it, there is nothing to send. Moments from meetings are never used for it.

Nothing measures how close an online copy is, so the settings page shows no percentage. The default model, `s3-pro-free`, is free under a fair-use limit that Fish Audio does not state. When it is reached, Nova's ordinary voice takes over as described above. How fast and how good it is in a call has not been measured yet.

## Getting better from meetings

Off until the person switches it on. Then, in every meeting they join while signed in:

- Nova tells them, and only them, that it is learning.
- It keeps stretches of at least two seconds in which nobody else made a sound, and only the six clearest. Until the call ends they exist only in memory.
- Each one is compared with the lines they recorded. Anything that is not clearly them is dropped, for example a colleague at the same laptop.
- Step 3 runs again with the new material.

The 20 best moments are kept. The person can listen to every one, delete it, or delete everything. Deleting a recording also discards the copy that may have been made from it.

This chooses better examples of the voice. It does not train the network, which would need a graphics card and much more audio.

## What stops misuse

- A copy can only be made from the signed-in account, of recordings that sound like one person, and heard only by its owner until Nova stands in for them.
- It is used only while standing in, and not while the person is in the call.
- Nova's first words are fixed in code, not left to the language model: that it is an AI, for whom, and that the voice is a copy.

Somebody could still record another person and claim the voice is their own. Pocket TTS's authors forbid copying a voice without its owner's consent, and so does the law in many places.

## Measurements

On a virtual machine with two processor cores and no graphics card:

|                                               |                                              |
| --------------------------------------------- | -------------------------------------------- |
| First sound of a sentence                     | about 0.3 s                                  |
| Time to make one second of speech             | 0.65 to 0.8 s                                |
| Making a copy                                 | 20 to 45 s                                   |
| Similarity, same person in two recordings     | 0.77 to 0.93 (five synthetic voices)         |
| Similarity, different people                  | at most 0.55                                 |
| Similarity, a person and their copy in a call | 0.69; the same copy and others, 0.14 to 0.38 |

These numbers come from a speaker recognition model and from English test voices, most of them synthetic. They say nothing about how convincing the copy sounds to people who know the person, and an accent far from the voices the model learned from comes through less well. The model speaks English; other languages use its English pronunciation.

## A fault in the published export

The ONNX file of the voice encoder contains the length of the recording it was exported with, so it used only the first second of any recording. `pocket.ts` corrects that number when it loads the file. With the recorded sample voices, similarity rose from 0.5 at best to 0.74. `pocket.ts` also makes the model's memory much smaller, which is up to twice as fast and sounds as much like the person.
