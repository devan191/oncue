<div align="center">

<img src="apps/web/src/app/icon.svg" width="72" alt="">

# OnCue

**Online meetings with a voice agent in the room.**

Nova joins your call, listens, and talks. It knows when a question is meant for it,<br>
stops when you interrupt, looks things up, takes the notes, and can go to standup for you.

[![Tests](https://github.com/devan191/oncue/actions/workflows/ci.yml/badge.svg)](https://github.com/devan191/oncue/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

[**Open the live site**](https://oncue-meet.malaysiawest.cloudapp.azure.com) · [Watch the turn-taking engine think](https://oncue-meet.malaysiawest.cloudapp.azure.com/lab) · [Run it yourself](#run-it-yourself) · [How it works](docs/architecture.md)

</div>

![Four people and Nova in a video call, with captions](docs/images/call.png)

The live site runs on a free student server. Guests only need a meeting link; creating an account needs an invite code. The Lab is open to everyone. (The people in the pictures are drawn; the app around them is real.)

## A meeting platform first

- **Everything a call needs.** HD video, screen sharing, chat, reactions, raised hands, live captions, a waiting room, host controls and keyboard shortcuts. In the browser, on laptops and phones, light and dark.
- **Before and after it.** Planned meetings with a link, a page for each meeting with its notes and transcript, and downloads as PDF, Word or text.
- **You, at your best.** Lens blur, six backdrops or your own picture, cut out down to single hairs. Touch-up, portrait light, low-light correction, automatic framing and seven filters. All of it runs in your own browser.

![Choosing a background before joining](docs/images/backgrounds.png)

## A colleague called Nova

Most voice agents are made for one person. Nova is made for a room.

|                                  |                                                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Knows who is being addressed** | "Nova said that yesterday" is ignored. "Nova, what did you say?" is answered. Follow-ups need no name.                                      |
| **Lets people finish**           | How long it waits depends on whether the sentence sounds complete, and on how that person usually pauses.                                   |
| **Can be interrupted**           | It lowers its voice, stops for real speech, and carries on after a cough or an "mm-hmm". It remembers only the words people actually heard. |
| **Raises its hand**              | When it has an answer but no gap. If the moment passes, it lets the answer go.                                                              |
| **Looks things up**              | It searches the web when a question needs it, answers aloud and puts the links into the chat.                                               |
| **Reads the chat**               | "@Nova when is the demo?" gets a typed answer, so nobody is interrupted.                                                                    |
| **Speaks up unasked**            | Only if you allow it: for questions nobody answers, or when the room is about to act on something its brief contradicts.                    |
| **Catches people up**            | Whoever arrives late is told privately what they missed.                                                                                    |
| **Writes the notes**             | Summary, decisions, to-dos with names and dates, and the questions still open.                                                              |
| **Explains itself**              | Every decision to speak or stay quiet is shown live, with its reason.                                                                       |

### Can't make it? Send Nova, in your voice

Write a short update, and Nova stands in for you. Read five lines aloud, and it does so with a copy of **your own voice**. The copy is made on the machine that runs OnCue, without a graphics card, and can improve from your meetings if you allow it. Servers too small for that can use an online service instead.

It always says first that it is an AI and that the voice is a copy. It answers only from your brief, makes no promises for you, and steps back when you join. A voice is only copied from its owner's account, with recorded agreement, and sending recordings to another company needs a second one. Everything can be deleted. [More about voices](docs/voice.md)

## The hard part: knowing when to speak

A one-to-one voice bot can treat every pause as its turn and every sound as an interruption. In a group, both rules fail: most pauses belong to someone else, and most sounds are not meant for the bot.

OnCue separates two questions that simpler bots merge:

1. **Has this person finished, and were they talking to me?** Tracked for each speaker.
2. **Is the floor free?** Tracked for the whole room.

The answers come from a conversation engine written for this project ([`packages/engine`](packages/engine)). It is a pure state machine: timestamped events in, effects out, no clock and no I/O. The same code runs in live calls, in tests on simulated time, and in your browser [in the Lab](https://oncue-meet.malaysiawest.cloudapp.azure.com/lab).

| 36 scripted group conversations | OnCue  | Wake-word bot | One-to-one bot |
| ------------------------------- | ------ | ------------- | -------------- |
| Conversations with no mistakes  | **33** | 13            | 3              |

The scripts were written for this project, so this compares bots with each other; it does not measure accuracy in real meetings. [How it was evaluated, including what it gets wrong](docs/evaluation.md).

![The same engine in the browser, with its reasons](docs/images/lab.png)

## Built to keep going

- **A service may fail.** If transcription fails, the next one takes over in the middle of the sentence. If a language model is busy, the next one answers. If a copied voice falls behind, Nova's ordinary voice takes over.
- **An agent may crash.** Another one takes over its call, transcript included.
- **It listens on your own graphics card, if you have one.** Qwen3-ASR then does the transcribing, free and without sending the sound to a service.
- **It fits on a small server.** The live site runs on 2 cores and 1 GB of memory. Each version is tested by GitHub, published, and installed by the server itself while nobody is in a call. The database is backed up every day.

## Run it yourself

You need Node 22 or newer, pnpm (`npm install -g pnpm`), Docker, and these free accounts:

|                                                    | For                              | Put in `.env`                                                                                                    |
| -------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [AssemblyAI](https://www.assemblyai.com/dashboard) | hearing accurately               | `ASSEMBLYAI_API_KEY`                                                                                             |
| [Deepgram](https://console.deepgram.com)           | speaking, and hearing in reserve | `DEEPGRAM_API_KEY`                                                                                               |
| [Groq](https://console.groq.com/keys)              | thinking                         | `LLM_API_KEY`                                                                                                    |
| [Tavily](https://app.tavily.com)                   | searching the web (optional)     | `TAVILY_API_KEY`                                                                                                 |
| [Fish Audio](https://fish.audio/app/api-keys/)     | copying voices online (optional) | `FISH_API_KEY`                                                                                                   |
| [LiveKit Cloud](https://cloud.livekit.io)          | carrying the call                | `LIVEKIT_URL` and `LIVEKIT_PUBLIC_URL` (both the same `wss://` address), `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` |

AssemblyAI is optional too: without its key, Deepgram does the listening and gets more words wrong.

LiveKit Cloud is optional for calls on one computer: keep the values in `.env.example` and the local server is used instead.

```bash
cp .env.example .env        # then fill in the keys
docker compose up -d        # if port 5432 is taken, set POSTGRES_PORT and change DATABASE_URL to match
pnpm install
pnpm db:migrate
pnpm preflight              # tries every service with your keys and times it
```

**On your own computer:** `pnpm dev`, then open <http://localhost:3000>, create an account and start a meeting. Nova joins by itself.

**To transcribe on your own graphics card:** `pnpm hearing:setup` once, then restart. It installs [Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR), an open model: the 1.7B version for cards with 6 GB or more (2.5 GB download, takes about 3 GB of the card's memory), or the 0.6B version for 3 GB or more (1 GB download). It tests itself on a recording and is used only if it is fast enough. The services above stay in reserve, for when it is loading or fails. Turn it off with `STT_PROVIDER=assemblyai` or `deepgram`.

After recording your lines under Settings, Your voice, `pnpm hearing` compares every transcriber you have on your own speech.

**To let Nova speak in your voice:** `pnpm voice:setup` once (about 130 MB), restart, then open Settings, Your voice. No key and no graphics card needed. Without it, and with a Fish Audio key, copies are made online for people who agree to that. [How it works](docs/voice.md).

**With other people, without deploying:** install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), then run `pnpm share`. It prints a public https link. Open that link yourself and start the meeting there, so that the invitation uses the same address. The link works while the command runs, and changes each time.

**For good:** see [Put it online](#put-it-online).

Wear headphones if two windows on one computer are in the same call.

To try the call without keys, run `pnpm dev:scripted` instead of `pnpm dev`. The agent then "hears" the same line whatever you say, and answers with a tone.

## Put it online

One script turns a small server into your own OnCue, with https, updates and backups. The [deployment guide](docs/deployment.md) starts with servers that cost nothing.

```bash
git clone https://github.com/devan191/oncue.git && cd oncue
sudo bash scripts/server.sh
```

## How it fits together

```mermaid
flowchart LR
  B[Browsers] <-->|WebRTC: sound, video, chat| L[LiveKit]
  B -->|HTTPS| W[Next.js] --> A[API]
  A --> P[(Postgres: data and job queue)]
  P --> G[Agent workers]
  G <-->|one audio stream per person| L
  G --> S[Qwen3-ASR on your graphics card, AssemblyAI or Deepgram: speech to text]
  G --> D[Deepgram: text to speech]
  G --> Q[Groq: language model]
  G --> T[Tavily: web search]
  G --> V[Copied voice: on the server, or Fish Audio]
```

|                                            |                                                                                   |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| [`packages/engine`](packages/engine)       | Turn-taking, addressing, interruptions, simulator and scenarios. No dependencies. |
| [`apps/agent`](apps/agent)                 | Joins calls: voice detection, transcription, replies, playout, recaps.            |
| [`apps/api`](apps/api)                     | Accounts, meetings, waiting room, call tokens. Fastify.                           |
| [`apps/web`](apps/web)                     | The meeting room and everything around it. Next.js.                               |
| [`packages/db`](packages/db)               | Schema, migrations and the job queue.                                             |
| [`packages/contracts`](packages/contracts) | Types and validation shared by all of them.                                       |

More in [architecture](docs/architecture.md), [voices](docs/voice.md) and [deployment](docs/deployment.md).

## Tests

```bash
pnpm test           # unit and integration tests (needs Postgres)
pnpm bench          # the comparison above, in full
pnpm e2e:livekit    # several people and the agent on a real LiveKit server
pnpm e2e:web        # people in separate browsers in one call (build the web app first)
```

The call tests use real WebRTC audio and real voice detection. Only the paid AI services are scripted. All of them run on GitHub for every change.

## Licence

MIT. The bundled voice detection model is [Silero VAD](https://github.com/snakers4/silero-vad), also MIT. Video effects use [MODNet](https://github.com/ZHKKKe/MODNet), and [MediaPipe](https://github.com/google-ai-edge/mediapipe) with its selfie segmentation model, all Apache 2.0. `pnpm voice:setup` downloads [Pocket TTS](https://github.com/kyutai-labs/pocket-tts) by Kyutai (weights CC BY 4.0, in the ONNX export published by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)) and the CAM++ speaker model by [3D-Speaker](https://github.com/modelscope/3D-Speaker), Apache 2.0. `pnpm hearing:setup` downloads [llama.cpp](https://github.com/ggml-org/llama.cpp), MIT, and [Qwen3-ASR](https://huggingface.co/ggml-org/Qwen3-ASR-1.7B-GGUF) by Alibaba, Apache 2.0. PDF downloads embed [Inter](https://github.com/rsms/inter) and [Noto Sans Devanagari](https://github.com/notofonts/devanagari), SIL Open Font License.
