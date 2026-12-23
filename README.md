# OnCue

Video calls with an AI that takes part like anyone else. Nova works out who is talking to whom, speaks when it is asked, stops when it is interrupted, and can go to standup for you.

![Four people and Nova in a video call, with captions](docs/images/call.png)

**The meeting:** video, screen sharing, chat, reactions, raised hands, live captions, waiting room, host controls, planned meetings, keyboard shortcuts, phones, light and dark.

**Your picture:** lens blur, virtual backgrounds or your own, cut out down to single hairs, touch-up, portrait light, low-light correction, automatic framing and filters. All before you join, and all in your own browser.

**Nova:** joins by itself, answers by voice or in the chat, tells late arrivals privately what they missed, and writes notes with decisions and to-dos, to download as PDF, Word or text.

**Your voice:** read five lines, and Nova stands in for you with a copy of your own voice, which gets better from your meetings if you let it.

## Why this is hard

A one-to-one voice bot can treat every pause as its turn and every sound as an interruption. In a group, both rules fail: most pauses belong to someone else, and most sounds are not meant for the bot.

OnCue separates two questions that simpler bots merge:

1. **Has this person finished, and were they talking to me?** Tracked for each speaker.
2. **Is the floor free?** Tracked for the whole room.

The answers come from a conversation engine written for this project ([`packages/engine`](packages/engine)). It is a pure state machine: timestamped events in, effects out, no clock and no I/O. The same code runs in live calls, in tests on simulated time, and in your browser at `/lab`.

| 36 scripted group conversations | OnCue  | Wake-word bot | One-to-one bot |
| ------------------------------- | ------ | ------------- | -------------- |
| Conversations with no mistakes  | **33** | 13            | 3              |

The scripts were written for this project, so this compares bots with each other; it does not measure accuracy in real meetings. [How it was evaluated, including what it gets wrong](docs/evaluation.md).

![The same engine in the browser, with its reasons](docs/images/lab.png)

## Run real calls

You need Node 22 or newer, pnpm (`npm install -g pnpm`), Docker, and these free accounts:

|                                                    | For                              | Put in `.env`                                                                                                    |
| -------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [AssemblyAI](https://www.assemblyai.com/dashboard) | hearing accurately               | `ASSEMBLYAI_API_KEY`                                                                                             |
| [Deepgram](https://console.deepgram.com)           | speaking, and hearing in reserve | `DEEPGRAM_API_KEY`                                                                                               |
| [Groq](https://console.groq.com/keys)              | thinking                         | `LLM_API_KEY`                                                                                                    |
| [Tavily](https://app.tavily.com)                   | searching the web (optional)     | `TAVILY_API_KEY`                                                                                                 |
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

**To let Nova speak in your voice:** `pnpm voice:setup` once (about 130 MB), restart, then open Settings, Your voice. No key and no graphics card needed. [How it works](docs/voice.md).

**With other people, without deploying:** install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), then run `pnpm share`. It prints a public https link. Open that link yourself and start the meeting there, so that the invitation uses the same address. The link works while the command runs, and changes each time.

**For good:** `sudo bash scripts/server.sh` on a small server sets up everything, with https. The [deployment guide](docs/deployment.md) starts with a free one.

Wear headphones if two windows on one computer are in the same call.

To try the call without keys, run `pnpm dev:scripted` instead of `pnpm dev`. The agent then "hears" the same line whatever you say, and answers with a tone.

## What it does

- **Knows who is being addressed.** "Nova said that yesterday" is ignored, "Nova, what did you say?" is answered, and follow-ups need no name.
- **Waits for people to finish.** The pause it needs depends on whether the sentence sounds complete and how that person usually pauses.
- **Gives way.** It lowers its voice, then stops for real speech and carries on after a cough or "mm-hmm". It remembers only the words people actually heard.
- **Raises its hand** when it has an answer but no gap, and drops the answer if the moment passes.
- **Speaks up unasked**, if you allow it: for questions nobody answers, or when the room is about to act on something its brief contradicts.
- **Stands in for you.** It always says it is an AI, answers only from your brief, makes no promises for you, and steps back if you join.
- **Reads the chat.** "@Nova when is the demo?" gets a typed answer, so nobody is interrupted.
- **Explains itself.** Every decision to speak or stay quiet is shown live with its reason.
- **Writes notes** with decisions, to-dos and the questions left for you.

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

The call tests use real WebRTC audio and real voice detection. Only the paid AI services are scripted.

## Licence

MIT. The bundled voice detection model is [Silero VAD](https://github.com/snakers4/silero-vad), also MIT. Video effects use [MODNet](https://github.com/ZHKKKe/MODNet), and [MediaPipe](https://github.com/google-ai-edge/mediapipe) with its selfie segmentation model, all Apache 2.0. `pnpm voice:setup` downloads [Pocket TTS](https://github.com/kyutai-labs/pocket-tts) by Kyutai (weights CC BY 4.0, in the ONNX export published by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)) and the CAM++ speaker model by [3D-Speaker](https://github.com/modelscope/3D-Speaker), Apache 2.0. `pnpm hearing:setup` downloads [llama.cpp](https://github.com/ggml-org/llama.cpp), MIT, and [Qwen3-ASR](https://huggingface.co/ggml-org/Qwen3-ASR-1.7B-GGUF) by Alibaba, Apache 2.0. PDF downloads embed [Inter](https://github.com/rsms/inter) and [Noto Sans Devanagari](https://github.com/notofonts/devanagari), SIL Open Font License.
