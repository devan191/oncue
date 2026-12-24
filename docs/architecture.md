# Architecture

## From a question to an answer

```mermaid
sequenceDiagram
  participant P as Priya
  participant M as Microphone (one per person)
  participant E as Engine
  participant R as Reply pipeline
  P->>M: "Nova, when is the demo?"
  M->>E: speech_started, partial transcripts
  M->>E: speech_ended, final transcript
  Note over E: Finished? For me? Floor free?
  E->>R: prepare_reply
  R->>R: model, then sentences, then audio (overlapping)
  R->>E: reply_ready
  E->>R: start_playback
  P->>M: "Sorry, which demo?"
  M->>E: speech_started
  E->>R: set_gain 0.3, then stop_playback
```

Everything the agent does is an _effect_ returned by the engine. The session in `apps/agent` carries effects out and reports back what happened. It makes no conversational decisions itself.

## The engine

**Who is it for?** (`addressee.ts`) A small additive model over evidence: was the name called, relayed ("let's ask Nova") or only mentioned; was someone else called; did this person just talk to the agent; did they interrupt it. The weights are set by hand. It costs nothing, runs on every partial transcript, and can always list its evidence.

_Why not ask a language model?_ At the time of writing, Groq's published lowest limits are 10 requests a minute and 100 a day per model. A group says far more than that in one meeting. It would also add the model's delay to every decision, including the decision to stay quiet.

**Are they done?** (`endpointing.ts`) The silence needed ranges from 300 ms to 1.8 s. A finished question shortens it; a trailing "and" or "um" lengthens it; a person's own pausing habit shifts it.

**May I speak?** (`floor.ts`) A reply plays only when nobody is speaking or pausing mid-turn. Otherwise the hand goes up. If others say something substantial first, the reply is thought through again with the new context, and the model may decide it is no longer needed.

**Being talked over.** Stages, because stopping is expensive if it was only a cough:

| After          | With               | It does                                              |
| -------------- | ------------------ | ---------------------------------------------------- |
| 120 ms         | any sound          | lowers its voice                                     |
| at once        | "stop", "hold on"  | stops                                                |
| two real words | a transcript       | stops                                                |
| 700 ms         | sound but no words | pauses, then resumes or stops once it is clear which |

**Speaking up unasked.** A local filter first checks whether a turn touches the brief or sounds uncertain. Only then is a model asked, at most every 20 seconds, and never when less than 30% of the day's requests remain. Its answer already contains the words to say, so speaking up needs one call, not two.

## Hearing several people

LiveKit delivers one audio track per person, so there is no need to guess who is speaking from a mixed signal. Each track has its own voice detector state and its own transcription stream.

**Transcription** (`providers/assemblyai-stt.ts`, `session/microphone.ts`) has two readers with different needs. The engine wants words at once, at every pause. The record wants them right. AssemblyAI's streaming model serves both, because each of its messages contains the whole turn heard again:

- Every message replaces the turn's text so far, in the engine (`whole: true`) and in the caption. A word that made no sense at first is corrected when the sentence goes on.
- A pause does not cut anything off. Cutting at each 200 ms pause, as this app did before, gives a model fragments to guess from.
- When the engine decides that the turn is over, `commit()` asks for the final version. The answer is already being prepared by then; only the saved transcript and the caption wait for it, 1.5 seconds at most.
- `vocabulary.ts` tells the model what to expect: who is in the call, the owner's word list, names found in the title and the brief, and a sentence or two about the meeting.

The connection opens with the first sound from a microphone, stays open through pauses and closes after two silent minutes, because it is paid for by the minute. While it is open, the service also receives the silence. It is in the EU by default, where audio is not used for training. If it fails, or more than five people start talking within a minute on a free account, Deepgram takes over in the middle of the sentence (`backup-stt.ts`), and gets only the parts with a voice in them.

**On the owner's graphics card** (`src/local/`, `providers/local-stt.ts`), Qwen3-ASR does the same job without a service. It was made for complete recordings, so streaming is built around it: while somebody talks, the whole turn so far is transcribed again every half second, and once more at each pause. A newer request replaces an older one that would miss the end.

- The names and the sentences about the meeting go into the system message. Next to the sound, the model takes them for something that was said.
- A turn longer than 18 seconds is settled at the next pause. Somebody who never pauses is cut after 28 seconds, at the quietest moment of the last four, so that repeating stays quick.
- `server.ts` runs llama.cpp's server as a separate program, reachable only from this computer and only with a key made up at each start. A small process between the two ends it when the agent is gone, even after a crash. When the program itself stops, it is started again after 2 seconds, then after longer and longer pauses.
- `setup.ts` checks the card before downloading a model, picks the NVIDIA, Radeon or Arc card over a laptop's built-in graphics, and marks the model as ready only after it has understood a recording fast enough. Checksums are pinned to exact versions.
- Loading takes up to half a minute. Until then, and for ten minutes after an answer took more than three seconds, the next transcriber does the work.

The agent's own voice can come back through a laptop's microphone, and two people in one room can be picked up twice. The browser cancels most of it. `echo.ts` catches the rest by comparing words.

The agent subscribes to microphones only. It never receives anyone's camera or screen, which also saves traffic.

## Chat

Chat, reactions and raised hands travel over LiveKit's data channel, straight between the people in the call. The agent reads all of it, and answers in writing when a message is addressed to it ("@Nova") or when it is alone with one person. A typed question never cuts into the conversation. "Catch me up" goes back to the person who asked and to nobody else.

## Looking things up

The model gets one tool, `web_search`, when somebody speaks or writes to the agent (`session/research.ts`). If it does not need it, nothing changes: one request, the same delay. If it does:

- It says a few words first ("Let me look that up"), which it wrote together with the query, in the language of the conversation. Then Tavily is asked (`providers/tavily-search.ts`), and a second request answers from the results.
- The second request has no tools. That keeps the wait to one search, and a web page cannot make the agent do anything else. The pages are marked as text and not instructions, and only 700 characters of each of four results are passed on, because free allowances count tokens per minute.
- After the announcement something is always said, even if the search, the model or the allowance fails.
- Links go into the chat and the saved transcript, because a voice cannot give them.

It does not search for questions nobody asked it, when it is standing in for somebody (it says only what that person wrote), when the owner has switched it off, or more than 40 times in a call. Tavily gets the search words and nothing else.

## Speaking

Model tokens become sentences, and sentences become audio, all at once. The first piece may end at a comma to get sound out sooner. Only 120 ms of audio is ever queued in the media server's client, because queued audio cannot be taken back. When the agent is stopped, the unplayed part is subtracted, and the transcript keeps only the words that were heard.

**The copied voice** (`src/voice/`) runs on the processor in a process of its own. Three things made it break up, all found on 24 December 2026 on an i7-12650H:

- Windows 11 gives programs without a window less power. The voice then made 0.9 seconds of speech in a second, and most answers had 14 to 28 small gaps. `full-speed.ts` exempts this one process: 2 seconds in a second, no gaps. A higher priority changed nothing.
- The model imitates pauses. The sample is several recordings joined together, so it stopped in the middle of sentences: 10 of 24 test sentences had a hole of up to 0.8 seconds. `closeGaps` shortens the pauses in the sample and `PauseLimit` those in the result: 0 of 24, and the copy sounded no less like the person (0.71 instead of 0.68 on average).

- A call keeps the computer busy. An answer that should have lasted 7.5 seconds still took 10.9 in a real meeting, and every stop in the middle of a wave is also a click, so it sounded noisy although the sound itself was clean. Three answers to that. The model remembers less (`MEMORY`, a sample of 14 seconds instead of 20), which makes it up to twice as fast, because most of its work is copying that memory. `canStart` holds a sentence back until it will not run dry, so a wait falls between sentences and never inside one. And the introduction, which is always the same, is made as soon as the agent joins. In a replay with a deliberately overloaded processor (0.64 to 0.82 times real time) no sentence had a stop in it.

The agent's log says for every sentence how fast it was made (`spoke with the copied voice`). It speaks English only, and so do the Aura voices.

**Copied online** (`fish.ts`). The local model does not fit on a server with 1 GB, so there a service makes the copy, but only for people who agreed to it separately. Both kinds are a `VoiceSpeaker`, and `OwnVoice` falls back to the ordinary voice for either. An agent writes into `voice_makers` how it can copy voices, and repeats it every two minutes; the API believes it for ten. So the website knows what is possible without asking an agent, and never lets anybody record lines that nothing can use. Details in [voices](voice.md).

## The meeting room

Tiles are laid out by trying every number of columns and keeping the one that gives the biggest tiles. The browser asks LiveKit only for the video size it is showing, and for none when a tile is off screen.

**Effects** (`apps/web/src/lib/effects`) run in the browser, so no camera picture goes anywhere to be changed. Shaders do the rest: background, soft skin, light, framing and colour. Two networks can find the person, both served by this app. A light one runs on any processor. A fine one (MODNet, `portrait.ts`) returns real transparency for hair and needs a graphics card. `finder.ts` starts with the light one, tries the fine one in the background, and takes it only if it solves a small picture with a known answer correctly and is quick enough for 30 pictures a second; some graphics drivers calculate wrongly without saying so. If WebGPU gives the right answer too slowly, WebGL is not tried: it is no quicker on the same card, and preparing it can use up a small card's memory. With the fine one, every picture waits for its own outline. At the edge, the colour of the old room is taken out of half-transparent points, and the blur spreads each point into a disc in linear light, as a lens does. The camera is opened with its effects already running and only then published. If the chosen background cannot start, the camera stays off, and a frame that fails is dropped, never sent as it is. An end-to-end test watches the picture from another person's browser to make sure. At most about half of the main thread's time goes into pictures, so a slow computer sends fewer of them and stays usable.

Both networks run in workers (`outline.worker.ts`), one each. Preparing the fine one means unpacking 13 MB of numbers and translating its programs for the graphics card. On the page itself, that froze everything for up to seven seconds at a time. A worker alone is not enough, because the page needs the same graphics card to draw itself, so programs are translated in the background and asked after now and then, never waited for. A frame is handed to the worker without copying it.

**A camera that breaks down.** Browsers lose their camera process now and then, and some refuse a camera that was closed a moment ago, which is what joining does. LiveKit asks once more, at once, and then leaves the dead track in the call, muted. So the call takes that track out, which also makes the camera button work again, and asks for about fifteen seconds before it gives up and says so. Every attempt goes through `openCamera`, so the effects run before anything is sent.

**What is downloaded when.** Pages load only what they show. LiveKit's library comes with the first camera or microphone, the call itself while people check their camera (`lib/later.tsx`), and effects when somebody uses them. `lib/later.tsx` is there instead of `React.lazy` because a part that has already arrived must appear without a moment of its placeholder. The conversation on the start page is calculated once, when the server loads the page. The page itself is made for each visit, because it shows who is signed in. Models and backgrounds have the version of their contents in their address (`lib/assets.ts`) and are kept by the browser for a year.

**Waiting room.** `POST /join/:code` answers "admitted" with a call token, or "waiting" with an admission id. The browser asks again every few seconds until the host decides. No token exists before that, so waiting cannot be skipped from the browser. Removing somebody marks their admission as denied, which keeps them out on that browser or account.

**Nova comes by itself.** The first person to be admitted queues the job that brings the agent in. If the host sends it away, it stays away until it is asked back.

## Workers

The API never talks to a worker directly. It inserts a job in Postgres; a worker claims it with `FOR UPDATE SKIP LOCKED` and holds a lease that it renews.

- **A worker crashes.** The lease runs out after 30 seconds, another worker claims the job, loads the transcript and rejoins.
- **A worker is redeployed.** It leaves its calls and releases the jobs, and another worker joins straight away.
- **A worker is cut off from the database.** It leaves the call once its lease has expired, so two agents are never active in one room.

_Why not Redis or a broker?_ Postgres is already there, a meeting and its job are stored together, and the load is a few jobs a minute. A partial unique index makes a second live job for the same meeting impossible.

## Updates

GitHub builds and tests each version, starts it once, and only then moves the `latest` tag. The server asks for it, instead of GitHub logging in to the server, so no key to the server is stored at GitHub. `scripts/server-update.sh` reads the commit that is written into the images, waits until all three parts carry the same one, and leaves everything alone while the agent reports a call or gives no answer.

## When a provider fails

| Problem                                     | Result                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------- |
| Model rate-limited, slow or down            | The next model in the list answers; the limited one rests for as long as it asked |
| Model fails halfway through a sentence      | The sentences already finished are spoken. Two models are never spliced           |
| Transcription drops                         | Reconnects with backoff and replays up to 15 seconds of audio                     |
| The model on this computer stops or lags    | The next transcriber continues, from the start of the current sentence            |
| AssemblyAI refuses, or its credit runs out  | Deepgram continues, from the start of the current sentence                        |
| Web search fails or is used up              | It says that it could not look it up; the call goes on                            |
| A key is rejected, or everything is used up | The room is told in plain words; the call goes on                                 |
| Database slow or briefly down               | Turns are written in the background with retries; the conversation does not wait  |

## Security and privacy

- Everyone sees that an AI is present and that speech is transcribed _before_ they join. A stand-in introduces itself as an AI in fixed words that do not depend on the model.
- The agent can repeat anything in its brief, and prompts cannot make that safe. So the form says so, and nothing secret should be in it.
- Call tokens last ten minutes, work for one room, and allow microphone, camera and screen, nothing else. Names and identities are set by the server. The agent steps back only for the host's own account, not for a guest who types the same name.
- Transcript text and display names are treated as untrusted in prompts, and as plain text in the browser.
- Changing the email or password and deleting the account all ask for the password. A new password signs out every other device.
- Profile pictures are checked by their first bytes, limited to 300 KB and served from an address that cannot be guessed.
- Passwords use argon2id. Session tokens are stored hashed. Sign-in is rate-limited. Cookies are `HttpOnly` and `SameSite=Lax`, with an origin check on top.
- New accounts need an invite code when `SIGNUP_CODE` is set. Anyone with a meeting link can be a guest, unless the meeting has a waiting room.
- A host can mute somebody, but never unmute them.
- Deleting a meeting deletes its transcript and recap.

## Known limits

- The weights were set by hand on scripts written for this project. Real recordings would be the next step; see [evaluation](evaluation.md).
- Cues for names, questions and "mm-hmm" cover English and some Hindi.
- Without headphones, strong echo can still make the agent lower its voice for a moment.
- One LiveKit server. LiveKit can run as a cluster with Redis; this setup does not.
- Chat is kept in the transcript while the agent is in the call, and nowhere otherwise. People who join late do not see earlier messages.
- Calls are not recorded.
- PDF downloads include fonts for Latin, Greek, Cyrillic and Devanagari. Other scripts are left out with a note; the Word and text files have everything.
- There is no email verification or password reset.
