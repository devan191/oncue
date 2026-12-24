# Deployment

Everything runs on one server, at one web address. One script sets it up.

## 1. Get a server

You need Ubuntu 22.04 or newer (or Debian 12) with a public IP address, on x86 or Arm.

| Memory | Good for                                          |
| ------ | ------------------------------------------------- |
| 1 GB   | Small calls, with LiveKit in the cloud. Tight     |
| 2 GB   | A few people using it now and then                |
| 4 GB   | Comfortable, also with LiveKit on the same server |

In use it takes about 600 MB. The server does not have to build anything: GitHub builds each version, tests it, starts it once and publishes it, and the script downloads that. Only on Arm processors does the script build it itself, which takes about 3 GB for a few minutes. It adds swap if there is too little memory.

[Azure for Students](https://azure.microsoft.com/en-us/free/students) needs no card, only a college email address: $100 for a year, and 750 hours a month of a `B2ats_v2` machine (2 cores, 1 GB) on top. The disk and the public IP address come out of the credit. Student accounts can only use a few regions, which the portal lists under Policy, "Allowed resource deployment regions".

[Oracle Cloud's Always Free tier](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) is enough too, but asks for a card: choose the shape `VM.Standard.A1.Flex` with Ubuntu. It is often out of capacity, so you may have to try again later. Any small paid server works the same way.

Hosts that put free services to sleep do not work: the agent has to be awake before somebody joins.

## 2. Open the ports

In the provider's firewall (Azure: the machine's network settings; Oracle: the subnet's security list), allow incoming:

| Port               | For                                                  |
| ------------------ | ---------------------------------------------------- |
| 22/tcp             | You, over SSH                                        |
| 80/tcp, 443/tcp    | The website                                          |
| 7881/tcp, 7882/udp | Sound and video, only if LiveKit runs on this server |

## 3. Get a name

Browsers only allow microphones on https pages, and https needs a name. A free one from [DuckDNS](https://www.duckdns.org) will do; a domain you own needs an A record. Point it at the server's IP address.

Without a name, press Enter when the script asks. It then uses `<your-ip>.sslip.io`.

## 4. Run the script

On the server:

```bash
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/devan191/oncue.git
cd oncue
sudo bash scripts/server.sh
```

It asks for the web address, your Deepgram and Groq keys, the optional ones (AssemblyAI, Tavily, Fish Audio), and where LiveKit should run. It then installs Docker, downloads OnCue, starts it, gets a certificate and prints the address with an **invite code**. People need that code to create an account, so strangers cannot use up your AI credit. Guests only need a meeting link.

### LiveKit: here or in the cloud?

|                        | LiveKit Cloud                      | On this server                               |
| ---------------------- | ---------------------------------- | -------------------------------------------- |
| Cost                   | Free up to a monthly limit         | Nothing extra, but uses the server's traffic |
| Video                  | Uses up the free gigabytes quickly | Limited by the server                        |
| Strict office networks | Usually works                      | May block it                                 |

LiveKit Cloud is the easier start. To switch later, edit `.env.prod` as `.env.prod.example` shows and run the script again.

## Updates

They install themselves. Every ten minutes the server looks for a new version, and installs it once GitHub has tested and published it and nobody is in a call. So whoever can push to the `main` branch controls the server: protect that GitHub account with two-factor authentication.

```bash
journalctl -u oncue-update -n 20                  # what it did
sudo systemctl disable --now oncue-update.timer   # stop doing it, until the script runs again
```

A server that builds its own version (`--build`) does not update by itself.

## Backups

The database holds everything except keys: accounts, meetings, notes, photos and voices. It is saved every day at 21:00 UTC to `/var/backups/oncue`, and the last 14 are kept.

They are on the same disk as the database, so copy them elsewhere too. On Windows, this fetches the newest one, checks that it arrived whole and keeps the last 30:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fetch-backup.ps1 -Server azureuser@1.2.3.4 -Key C:\Users\you\.ssh\key.pem
```

To put one back, on the server. This replaces everything that is there now, so it saves that first:

```bash
sudo bash scripts/server-backup.sh
prod stop api agent web
prod exec -T postgres psql -q -U interject -d postgres -c 'drop database interject' -c 'create database interject'
sudo gunzip -c /var/backups/oncue/oncue-DATE.sql.gz | prod exec -T postgres psql -q -v ON_ERROR_STOP=1 -U interject interject
prod up -d --no-build
```

(`prod` is defined below.)

## Looking after it

```bash
# Update now
git pull && sudo bash scripts/server.sh

# Run your own changes instead of the published version
sudo bash scripts/server.sh --build

# Change a key or the invite code, then run the script again
sudo nano .env.prod

# See what is going on
alias prod='sudo docker compose -f docker-compose.prod.yml --env-file .env.prod'
prod ps
prod logs --tail 100 -f agent api

# Back up the database now
sudo bash scripts/server-backup.sh
```

Do not delete `.env.prod`: it holds the database password. Database changes are applied before a new version starts, and agents hand their calls over before they stop.

## When something is wrong

| What you see                                       | Likely reason                                                   |
| -------------------------------------------------- | --------------------------------------------------------------- |
| The page does not open                             | Port 80 or 443 is closed in the provider's firewall             |
| The page opens, but the call says "Reconnecting"   | Ports 7881 and 7882 are closed, or the LiveKit address is wrong |
| Nova never joins, or says a service is unavailable | A key is wrong or used up: `prod logs agent`                    |
| The script says the name points elsewhere          | The DNS record is wrong or a minute old                         |

## Speaking in your own voice

Optional, and there are two ways. [How they differ](voice.md).

**On the server.** Nothing leaves it. The models need about 1 GB of memory and a processor core to themselves while Nova speaks, so the smallest free servers are too small for them.

```bash
prod exec agent node scripts/voice-setup.mjs
prod restart agent
```

They are kept in a volume and survive updates.

**With Fish Audio.** For small servers. Recordings of the people who agree to it are sent to that company. Make a free key at [fish.audio](https://fish.audio/app/api-keys/), put it into `.env.prod` as `FISH_API_KEY=…` and run the script again.

## More capacity

Agents are independent, so run more of them: `prod up -d --scale agent=3`. Each takes `AGENT_MAX_SESSIONS` calls. The free AI tiers run out long before one agent does. A call is ended for the agent after `AGENT_MAX_MINUTES`.

## Watching it

`/healthz`, `/readyz` and `/metrics` (Prometheus format) are on the API (4000) and the agent (4100), inside the server only. The API's metrics need `METRICS_TOKEN`.

|                                             |                                                                |
| ------------------------------------------- | -------------------------------------------------------------- |
| `interject_agent_reply_seconds`             | Reply delay by stage: `total`, `model`, `voice`                |
| `interject_agent_barge_ins_total`           | How often the agent is cut off. A rise means it talks too much |
| `interject_agent_transcribed_seconds_total` | What transcription is costing                                  |
| `interject_agent_provider_errors_total`     | Failing or exhausted services                                  |
| `interject_agent_searches_total`            | Web searches. 1,000 a month are free                           |
